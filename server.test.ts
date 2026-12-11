import { setTimeout as sleep } from "node:timers/promises";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GITHUB_ACTIONS_TAG, SNAPSHOT_TAG, threadIndicatorSchema } from "./contract";
import { readActiveGithubRuns } from "./lib/github-actions";
import plugin from "./server";

vi.mock("node:timers/promises", { spy: true });
vi.mock("./lib/github-actions", { spy: true });

it("updates the active runs while watched and discards them after the last watch", async () => {
  const { bb, harness } = createFakePluginHost({
    settings: { githubExtraRepositories: "acme/frontend" },
    sdk: {
      projects: {
        list: async () => [{
          id: "project_1",
          kind: "standard",
          name: "Backend",
          gitRemoteUrl: "git@github.com:acme/backend.git",
          createdAt: 0,
          updatedAt: 0,
          sources: [],
        }],
      },
    },
  });
  const readRuns = vi.mocked(readActiveGithubRuns);
  const run = {
    id: 123,
    repository: "acme/backend",
    workflow: "CI",
    branch: "develop",
    startedAt: "2026-12-04T13:00:00Z",
    url: "https://github.com/acme/backend/actions/runs/123",
    progress: { completed: 1, total: 5 },
  };
  const updatedRun = { ...run, progress: { completed: 4, total: 5 } };
  readRuns
    .mockResolvedValueOnce({ runs: [run], failedRepositories: [], requests: 12 })
    .mockResolvedValueOnce({ runs: [updatedRun], failedRepositories: [], requests: 3 })
    .mockResolvedValueOnce({ runs: [], failedRepositories: ["acme/frontend"], requests: 2 });
  let nextPoll = () => {};
  const pause = vi.mocked(sleep).mockImplementation((_ms, value, options) => new Promise((resolve) => {
    nextPoll = () => resolve(value);
    options?.signal?.addEventListener("abort", nextPoll, { once: true });
  }));

  const snapshot = () => harness.behavior.callRpc("githubActions", {});
  try {
    vi.spyOn(Date, "now").mockReturnValue(1_796_389_200_000);
    await plugin(bb);
    expect(await snapshot()).toMatchObject({ checkedAt: null, runs: [] });
    expect(readRuns).not.toHaveBeenCalled();
    const stop = harness.behavior.experimental_watchRpc("githubActions", { input: {} });
    await vi.waitFor(async () => expect(await snapshot()).toMatchObject({ runs: [run] }));
    const [repos, signal] = readRuns.mock.calls[0]!;
    expect([...repos].sort()).toEqual(["acme/backend", "acme/frontend"]);
    expect(harness.inspection.experimental_rpcInvalidations).toEqual([[GITHUB_ACTIONS_TAG]]);
    expect(pause).toHaveBeenCalledExactlyOnceWith(12_000, undefined, { signal });

    nextPoll();
    await vi.waitFor(async () => expect(await snapshot()).toMatchObject({ runs: [updatedRun] }));

    nextPoll();
    await vi.waitFor(async () => expect(await snapshot()).toMatchObject({
      runs: [],
      failedRepositories: ["acme/frontend"],
      discoveryFailed: false,
    }));
    expect(harness.inspection.experimental_rpcInvalidations).toEqual([
      [GITHUB_ACTIONS_TAG], [GITHUB_ACTIONS_TAG], [GITHUB_ACTIONS_TAG],
    ]);

    stop();
    expect(signal.aborted).toBe(true);
    await vi.waitFor(async () => expect(await snapshot()).toMatchObject({ checkedAt: null, runs: [] }));
    expect(readRuns).toHaveBeenCalledTimes(3);
  } finally {
    await harness.lifecycle.dispose();
    vi.restoreAllMocks();
  }
});

describe("thread status indicators", () => {
  const row = (id: string, overrides: object = {}) => ({
    id,
    projectId: "project_1",
    parentThreadId: null,
    parentNotifications: "auto",
    title: id,
    titleFallback: null,
    createdAt: 1,
    status: "idle",
    runtime: { displayStatus: "idle" },
    queuedWork: "none",
    hasPendingInteraction: false,
    activity: {
      activeBackgroundAgentCount: 1,
      activeBackgroundCommandCount: 2,
      activePlanModeCount: 0,
      activeWorkflowCount: 3,
    },
    lastReadAt: 10,
    latestAttentionAt: 10,
    archivedAt: null,
    pinnedAt: null,
    sectionId: null,
    environmentName: null,
    environmentBranchName: null,
    environmentIsWorktree: null,
    environmentPath: null,
    environmentHostId: null,
    ...overrides,
  });
  const indicator = (kind: string, color = "oklch(0.60 0.10 250)") => ({
    kind,
    label: "Done",
    detail: "Awaiting acceptance",
    color: { light: color, dark: color },
  });

  async function watch(statusCard: (input: unknown) => unknown) {
    const statusCardInputs: unknown[] = [];
    const { bb, harness } = createFakePluginHost({
      sdk: {
        projects: { list: async () => [] },
        hosts: { list: async () => [] },
        threads: {
          list: async () => [row("thr_1"), row("thr_2", { parentThreadId: "thr_1", runtime: { displayStatus: "waiting-for-host" } }), row("thr_3")],
          experimental_listPluginMetadata: async () => ({ threads: [] }),
          defaultExecutionOptions: async () => null,
          timeline: async () => ({ rows: [] }),
        },
        plugins: {
          callRpc: async ({ pluginId, input, outputSchema }: {
            pluginId: string;
            input: unknown;
            outputSchema: { parse(value: unknown): unknown };
          }) => {
            if (pluginId !== "thread-status-card") throw new Error(`no plugin ${pluginId}`);
            statusCardInputs.push(input);
            return outputSchema.parse(statusCard(input));
          },
        },
      } as never,
    });
    let nextPoll = () => {};
    vi.mocked(sleep).mockImplementation((_ms, value, options) => new Promise((resolve) => {
      nextPoll = () => resolve(value);
      options?.signal?.addEventListener("abort", nextPoll, { once: true });
    }));
    await plugin(bb);
    const stop = harness.behavior.experimental_watchRpc("snapshot", { input: {} });
    const snapshot = async () =>
      (await harness.behavior.callRpc("snapshot", {})) as { threads: { threadId: string; indicator: unknown }[] };
    const indicatorOf = async (threadId: string) =>
      (await snapshot()).threads.find((thread) => thread.threadId === threadId)?.indicator;
    await vi.waitFor(async () => expect((await snapshot()).threads).toHaveLength(3));
    const tick = async () => {
      const calls = statusCardInputs.length;
      nextPoll();
      await vi.waitFor(() => expect(statusCardInputs.length).toBeGreaterThan(calls));
      await vi.waitFor(() => expect(vi.mocked(sleep).mock.calls.length).toBeGreaterThan(calls));
    };
    return { harness, stop, snapshot, indicatorOf, tick, statusCardInputs };
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("puts valid indicators on the cards and drops a bad colour or kind", async () => {
    const { harness, indicatorOf, statusCardInputs } = await watch(() => ({
      indicators: [
        { threadId: "thr_1", ...indicator("done") },
        { threadId: "thr_2", ...indicator("waiting", "red;background:url(https://x)") },
        { threadId: "thr_3", ...indicator("purple") },
      ],
    }));
    try {
      expect(await indicatorOf("thr_1")).toEqual(indicator("done"));
      expect(await indicatorOf("thr_2")).toBeNull();
      expect(await indicatorOf("thr_3")).toBeNull();
      expect(statusCardInputs[0]).toMatchObject({
        threads: [
          {
            id: "thr_1",
            parentThreadId: null,
            status: "idle",
            runtimeStatus: "idle",
            queuedWork: "none",
            hasPendingInteraction: false,
            activity: { workflows: 3, backgroundAgents: 1, backgroundCommands: 2 },
            latestAttentionAt: 10,
          },
          { id: "thr_2", parentThreadId: "thr_1", runtimeStatus: "waiting-for-host" },
          { id: "thr_3" },
        ],
      });
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  it("rejects an overlong colour even in oklch form", () => {
    expect(threadIndicatorSchema.safeParse(indicator("done", `oklch(${"0 ".repeat(30)})`)).success).toBe(false);
    expect(threadIndicatorSchema.safeParse(indicator("done")).success).toBe(true);
  });

  it("shows no strip and warns once without thread-status-card", async () => {
    const { harness, indicatorOf, tick } = await watch(() => {
      throw new Error('plugin "thread-status-card" has no rpc method "indicators"');
    });
    try {
      await tick();
      expect(await indicatorOf("thr_1")).toBeNull();
      const warnings = harness.inspection.logEntries.filter((entry) => entry.message.includes("indicators"));
      expect(warnings).toHaveLength(1);
      expect(warnings[0]!.level).toBe("warn");
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  it("invalidates the snapshot only when an indicator changes", async () => {
    let kind = "done";
    const { harness, indicatorOf, tick } = await watch(() => ({
      indicators: [{ threadId: "thr_1", ...indicator(kind) }],
    }));
    try {
      const invalidations = () => harness.inspection.experimental_rpcInvalidations.filter(([tag]) => tag === SNAPSHOT_TAG).length;
      const before = invalidations();
      await tick();
      expect(invalidations()).toBe(before);
      kind = "accepted";
      await tick();
      await vi.waitFor(async () => expect(await indicatorOf("thr_1")).toMatchObject({ kind: "accepted" }));
      expect(invalidations()).toBe(before + 1);
    } finally {
      await harness.lifecycle.dispose();
    }
  });
});

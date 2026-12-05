import { setTimeout as sleep } from "node:timers/promises";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { GITHUB_ACTIONS_TAG } from "./contract";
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

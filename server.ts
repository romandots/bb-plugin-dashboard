// bb-plugin-dashboard — backend entry.
//
// Aggregates three worlds into one snapshot the nav panel renders:
//   1. machine metrics, sampled by our own host entry on every enrolled host;
//   2. bb threads, enriched with project/task (builtin `tasks` plugin RPC),
//      the thread-status-card metadata and status colour, and the last chat
//      message;
//   3. the slonk flow, read from Plane REST (read-only, see SPEC.md).
// The producer only runs while a client watches the `snapshot` read
// (experimental_whileWatched); every tick invalidates the tag only when the
// payload actually changed, so an idle fleet costs nothing on the wire.
import { basename } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  dashboardRpcContract,
  GITHUB_ACTIONS_TAG,
  hostStatsContract,
  SNAPSHOT_TAG,
  threadIndicatorSchema,
  type GitHubActionsSnapshot,
  type HostStats,
  type Snapshot,
  type SlonkFlow,
  type ThreadIndicator,
  type ThreadState,
} from "./contract";
import {
  buildCrumbs,
  buildMachineViews,
  buildSnapshot,
  extractLastMessage,
  readStageCard,
  type HostInput,
  type ThreadInput,
} from "./lib/aggregate";
import {
  extraGithubRepositoriesSchema,
  githubRepositories,
  readActiveGithubRuns,
} from "./lib/github-actions";
import { parseSlonkRef, PlaneClient, type PlaneSettings } from "./lib/plane";

const TICK_MS = 5000;
const GITHUB_ACTIONS_TICK_MS = 10_000;
const SLOW_EVERY_MS = 60_000;
const TASK_INDEX_EVERY_MS = 300_000;
const THREAD_PAGE_LIMIT = 200;
const THREAD_PAGE_CAP = 5;
const METADATA_BATCH = 200;
const ENRICH_CONCURRENCY = 4;
const BUSY_STATUSES = new Set(["starting", "active", "stopping", "pending"]);

/** https anywhere, http only on loopback (local Plane stacks). */
const planeUrlSchema = z.string().max(300).refine((value) => {
  if (value === "") return true;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash) return false;
    if (url.protocol === "https:") return true;
    return (
      url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    );
  } catch {
    return false;
  }
}, "Use https, or http on localhost only");

async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  signal: AbortSignal,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const runners = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      for (;;) {
        signal.throwIfAborted();
        const index = next;
        next += 1;
        if (index >= items.length) return;
        results[index] = await worker(items[index] as T);
      }
    },
  );
  await Promise.all(runners);
  return results;
}

interface TaskRow {
  id: string;
  key: string;
  title: string;
  parentTaskId: string | null;
}

const tasksListSchema = z.object({
  tasks: z
    .array(
      z.object({
        id: z.string().max(64),
        key: z.string().max(40),
        title: z.string().max(300),
        parentTaskId: z.string().max(64).nullable(),
      }),
    )
    .max(2000),
});

const taskThreadsSchema = z.object({
  taskThreads: z
    .array(z.object({ taskId: z.string().max(64), threadId: z.string().max(64) }))
    .max(500),
});

const taskCardMetaSchema = z.object({
  cards: z
    .array(
      z.object({
        taskId: z.string().max(64),
        activeThreads: z
          .array(
            z.object({ taskId: z.string().max(64), threadId: z.string().max(64) }),
          )
          .max(500),
      }),
    )
    .max(2000),
});

// A malformed entry is dropped on its own; that card just has no status bar.
const indicatorsSchema = z.object({
  indicators: z
    .array(
      z
        .object({ threadId: z.string().max(64), ...threadIndicatorSchema.shape })
        .nullable()
        .catch(null),
    )
    .max(THREAD_PAGE_LIMIT * THREAD_PAGE_CAP),
});

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    planeBaseUrl: {
      type: "string",
      label: "Plane API base URL",
      description:
        "Slonk's Plane REST root, e.g. https://plane.example.com/api/v1. Blank disables the flow stepper.",
      default: "",
      experimental_schema: planeUrlSchema,
    },
    planeToken: {
      type: "string",
      label: "Plane API token",
      description:
        "Read-only Plane API key. Stored in the plugin's secrets file; never sent to clients, snapshots or logs.",
      secret: true,
    },
    planeWorkspace: {
      type: "string",
      label: "Plane workspace slug",
      default: "",
      experimental_schema: z
        .string()
        .max(64)
        .refine(
          (value) => value === "" || /^[a-z0-9-]+$/.test(value),
          "Lowercase slug characters only",
        ),
    },
    planeWebUrl: {
      type: "string",
      label: "Plane web URL (optional)",
      description: "Defaults to the API base without /api/v1.",
      default: "",
      experimental_schema: planeUrlSchema,
    },
    pollIntervalMs: {
      type: "number",
      label: "Refresh interval, ms",
      experimental_schema: z.number().int().min(2000).max(60_000),
      default: TICK_MS,
    },
    githubExtraRepositories: {
      type: "string",
      label: "Additional GitHub Actions repositories",
      description: "GitHub owner/repo entries separated by commas or spaces. GitHub repositories attached to bb projects are already included.",
      default: "",
      experimental_schema: extraGithubRepositoriesSchema,
    },
  });

  const hostClient = bb.hosts.experimental_client({
    contract: hostStatsContract,
  });

  const stats = new Map<string, HostStats | null>();
  const statsErrors = new Map<string, string>();
  const lastMessage = new Map<string, ThreadInput["lastMessage"]>();
  const attentionAt = new Map<string, number>();
  const modelCache = new Map<string, { at: number; model: string | null }>();
  const slonkCache = new Map<string, { at: number; flow: SlonkFlow | null }>();
  let planeSettings: PlaneSettings | null = null;
  let projects = new Map<string, string>();
  let projectsAt = 0;
  let taskByThread = new Map<string, TaskRow>();
  let taskById = new Map<string, TaskRow>();
  let taskIndexAt = 0;
  let taskIndexBackoffUntil = 0;
  let snapshot: Snapshot = {
    generatedAt: 0,
    machines: [],
    threads: [],
    slonkEnabled: false,
  };
  let fingerprint = "";
  const emptyGithubActions: GitHubActionsSnapshot = {
    checkedAt: null,
    runs: [],
    failedRepositories: [],
    discoveryFailed: false,
  };
  let githubActions = emptyGithubActions;
  let githubActionsWatch: AbortSignal | null = null;

  const warnOnce = (() => {
    const seen = new Map<string, number>();
    return (cause: string, message: string) => {
      const now = Date.now();
      const last = seen.get(cause) ?? 0;
      if (now - last < SLOW_EVERY_MS) return;
      seen.set(cause, now);
      bb.log.warn(message);
    };
  })();

  async function refreshSlow(now: number, signal: AbortSignal) {
    if (now - projectsAt >= SLOW_EVERY_MS) {
      try {
        const projectList = await bb.sdk.projects.list({ includePersonal: true });
        projects = new Map(projectList.map((project) => [project.id, project.name]));
        projectsAt = now;
      } catch (error) {
        warnOnce(
          "projects",
          `dashboard: projects.list failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    signal.throwIfAborted();
    // Live thread→task links for busy threads, one call per refresh.
    try {
      const meta = await bb.sdk.plugins.callRpc({
        pluginId: "tasks",
        method: "listTaskCardMeta",
        input: {},
        outputSchema: taskCardMetaSchema,
      });
      const next = new Map(taskByThread);
      for (const card of meta.cards) {
        const task = taskById.get(card.taskId);
        if (task === undefined) continue;
        for (const row of card.activeThreads) next.set(row.threadId, task);
      }
      taskByThread = next;
    } catch (error) {
      warnOnce(
        "task-meta",
        `dashboard: tasks.listTaskCardMeta failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    signal.throwIfAborted();
    if (now < taskIndexBackoffUntil || now - taskIndexAt < TASK_INDEX_EVERY_MS) {
      return;
    }
    try {
      const listed = await bb.sdk.plugins.callRpc({
        pluginId: "tasks",
        method: "listAllTasks",
        input: {},
        outputSchema: tasksListSchema,
      });
      const byId = new Map(listed.tasks.map((task) => [task.id, task]));
      const links = await mapLimit(listed.tasks, 8, signal, async (task) => {
        try {
          return await bb.sdk.plugins.callRpc({
            pluginId: "tasks",
            method: "listTaskThreads",
            input: { taskId: task.id },
            outputSchema: taskThreadsSchema,
          });
        } catch {
          return { taskThreads: [] as { taskId: string; threadId: string }[] };
        }
      });
      signal.throwIfAborted();
      const byThread = new Map<string, TaskRow>();
      for (const linked of links) {
        for (const row of linked.taskThreads) {
          const task = byId.get(row.taskId);
          if (task !== undefined) byThread.set(row.threadId, task);
        }
      }
      taskById = byId;
      taskByThread = byThread;
      taskIndexAt = now;
      taskIndexBackoffUntil = 0;
    } catch (error) {
      signal.throwIfAborted();
      taskIndexBackoffUntil = now + SLOW_EVERY_MS;
      warnOnce(
        "task-index",
        `dashboard: tasks index refresh failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async function refreshStats(hosts: readonly HostInput[], signal: AbortSignal) {
    await Promise.all(
      hosts
        .filter((host) => host.online)
        .map(async (host) => {
          try {
            const sample = await hostClient.call("sample", {}, {
              hostId: host.id,
              timeoutMs: 8000,
              signal,
            });
            if (signal.aborted) return;
            stats.set(host.id, sample);
            statsErrors.delete(host.id);
          } catch {
            if (signal.aborted) return;
            stats.set(host.id, null);
            statsErrors.set(host.id, "machine sample unavailable");
          }
        }),
    );
  }

  async function readStageCards(threadIds: readonly string[], signal: AbortSignal) {
    const cards = new Map<string, ReturnType<typeof readStageCard>>();
    for (let start = 0; start < threadIds.length; start += METADATA_BATCH) {
      signal.throwIfAborted();
      const batch = threadIds.slice(start, start + METADATA_BATCH);
      try {
        const listed = await bb.sdk.threads.experimental_listPluginMetadata({
          pluginId: "thread-status-card",
          threadIds: batch,
        });
        for (const entry of listed.threads) {
          cards.set(entry.threadId, readStageCard(entry.metadata));
        }
      } catch (error) {
        warnOnce(
          "stage-cards",
          `dashboard: stage metadata read failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return cards;
  }

  async function readModel(threadId: string, now: number): Promise<string | null> {
    const cached = modelCache.get(threadId);
    if (cached !== undefined && now - cached.at < SLOW_EVERY_MS) {
      return cached.model;
    }
    let model: string | null = null;
    try {
      const execution = await bb.sdk.threads.defaultExecutionOptions({ threadId });
      model = execution?.model ?? null;
    } catch {
      model = cached?.model ?? null;
    }
    modelCache.set(threadId, { at: now, model });
    return model;
  }

  async function readLastMessage(
    threadId: string,
    latestAttentionAt: number,
  ): Promise<ThreadInput["lastMessage"]> {
    if (attentionAt.get(threadId) === latestAttentionAt) {
      return lastMessage.get(threadId) ?? null;
    }
    try {
      const window = await bb.sdk.threads.timeline({ threadId });
      const message = extractLastMessage(window.rows);
      attentionAt.set(threadId, latestAttentionAt);
      lastMessage.set(threadId, message);
      return message;
    } catch (error) {
      warnOnce(
        `timeline:${threadId}`,
        `dashboard: timeline read failed for ${threadId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return lastMessage.get(threadId) ?? null;
    }
  }

  async function readSlonk(
    ref: { identifier: string; sequence: number } | null,
    plane: PlaneClient | null,
    inFlight: Map<string, Promise<SlonkFlow | null>>,
    now: number,
    signal: AbortSignal,
  ): Promise<SlonkFlow | null> {
    if (plane === null || ref === null || signal.aborted) return null;
    const key = `${ref.identifier}-${ref.sequence}`;
    const cached = slonkCache.get(key);
    if (cached !== undefined && now - cached.at < SLOW_EVERY_MS) {
      return cached.flow;
    }
    const running = inFlight.get(key);
    if (running !== undefined) return running;
    const pending = (async () => {
      let flow: SlonkFlow | null = null;
      try {
        flow = await plane.flowFor(ref.identifier, ref.sequence);
      } catch (error) {
        if (!signal.aborted) {
          const reason = error instanceof Error && /^Plane API returned HTTP \d{3}$/.test(error.message)
            ? error.message
            : "unexpected response or connection failure";
          warnOnce("plane", `dashboard: Plane lookup failed: ${reason}`);
        }
      }
      if (!signal.aborted) slonkCache.set(key, { at: now, flow });
      return flow;
    })();
    inFlight.set(key, pending);
    return pending;
  }

  async function listOpenThreads(signal: AbortSignal) {
    const rows: Awaited<ReturnType<typeof bb.sdk.threads.list>> = [];
    for (let page = 0; page < THREAD_PAGE_CAP; page += 1) {
      signal.throwIfAborted();
      const batch = await bb.sdk.threads.list({
        archived: false,
        limit: THREAD_PAGE_LIMIT,
        offset: rows.length,
      });
      rows.push(...batch);
      if (batch.length < THREAD_PAGE_LIMIT) break;
    }
    return rows;
  }

  /** Status colours from thread-status-card, which owns the rule. */
  async function readIndicators(
    threads: Awaited<ReturnType<typeof listOpenThreads>>,
    signal: AbortSignal,
  ) {
    const indicators = new Map<string, ThreadIndicator>();
    try {
      const result = await bb.sdk.plugins.callRpc({
        pluginId: "thread-status-card",
        method: "indicators",
        input: {
          threads: threads.map((thread) => ({
            id: thread.id,
            parentThreadId: thread.parentThreadId,
            status: thread.status,
            runtimeStatus: thread.runtime.displayStatus,
            queuedWork: thread.queuedWork,
            hasPendingInteraction: thread.hasPendingInteraction,
            activity: {
              workflows: thread.activity.activeWorkflowCount,
              backgroundAgents: thread.activity.activeBackgroundAgentCount,
              backgroundCommands: thread.activity.activeBackgroundCommandCount,
            },
            latestAttentionAt: thread.latestAttentionAt,
          })),
        },
        outputSchema: indicatorsSchema,
        signal,
      });
      for (const entry of result.indicators) {
        if (entry === null) continue;
        const { threadId, ...indicator } = entry;
        indicators.set(threadId, indicator);
      }
    } catch (error) {
      signal.throwIfAborted();
      warnOnce(
        "indicators",
        `dashboard: thread-status-card indicators unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return indicators;
  }

  async function refresh(now: number, signal: AbortSignal) {
    const cfg = await settings.get();
    if (signal.aborted) return;
    const baseUrl = cfg.planeBaseUrl.trim();
    const token = cfg.planeToken?.trim() ?? "";
    const workspace = cfg.planeWorkspace.trim();
    const webUrl = cfg.planeWebUrl.trim() || null;
    const nextPlaneSettings = baseUrl && token && workspace &&
      planeUrlSchema.safeParse(baseUrl).success &&
      (webUrl === null || planeUrlSchema.safeParse(webUrl).success)
      ? { baseUrl, token, workspace, webUrl }
      : null;
    if (JSON.stringify(planeSettings) !== JSON.stringify(nextPlaneSettings)) {
      slonkCache.clear();
      planeSettings = nextPlaneSettings;
    }
    const plane = planeSettings === null ? null : new PlaneClient(planeSettings, fetch, signal);
    const slonkInFlight = new Map<string, Promise<SlonkFlow | null>>();

    await refreshSlow(now, signal);
    signal.throwIfAborted();
    const hostList = await bb.sdk.hosts.list();
    signal.throwIfAborted();
    const hosts: HostInput[] = hostList
      .filter((host) => host.lifecycle.phase !== "destroyed" && host.lifecycle.phase !== "removing")
      .map((host) => ({
        id: host.id,
        name: host.name,
        online:
          host.status === "connected" && host.lifecycle.phase === "active",
      }));
    const liveHostIds = new Set(hosts.map((host) => host.id));
    for (const key of stats.keys()) {
      if (!liveHostIds.has(key)) {
        stats.delete(key);
        statsErrors.delete(key);
      }
    }
    await refreshStats(hosts, signal);
    if (signal.aborted) return;
    const hostsById = new Map(hosts.map(({ id, name }) => [id, { id, name }]));

    const threadList = await listOpenThreads(signal);
    const [indicators, stageCards] = await Promise.all([
      readIndicators(threadList, signal),
      readStageCards(threadList.map((thread) => thread.id), signal),
    ]);

    const cards: ThreadInput[] = await mapLimit(
      threadList,
      ENRICH_CONCURRENCY,
      signal,
      async (thread): Promise<ThreadInput> => {
        const busy = BUSY_STATUSES.has(thread.status);
        const isUnread = (thread.lastReadAt ?? 0) < thread.latestAttentionAt;
        const needsAttention = thread.hasPendingInteraction || isUnread || thread.queuedWork === "failed";
        const state: ThreadState = thread.hasPendingInteraction
          ? "waiting"
          : thread.status === "error"
            ? "error"
            : busy
              ? "running"
              : "finished";
        const stageCard =
          stageCards.get(thread.id) ?? readStageCard(null);
        const branch =
          thread.environmentBranchName ??
          (thread.environmentIsWorktree === true && thread.environmentPath !== null
            ? basename(thread.environmentPath)
            : null);
        const task = taskByThread.get(thread.id) ?? null;
        const slonkRef = parseSlonkRef(thread.environmentBranchName);
        const model = await readModel(thread.id, now);
        signal.throwIfAborted();
        const lastMessage = await readLastMessage(thread.id, thread.latestAttentionAt);
        signal.throwIfAborted();
        return {
          id: thread.id,
          title: thread.title ?? thread.titleFallback ?? "Untitled thread",
          createdAt: thread.createdAt,
          busy,
          state,
          needsAttention,
          actionTarget: {
            projectId: thread.projectId,
            parentThreadId: thread.parentThreadId,
            parentNotifications: thread.parentNotifications,
            archivedAt: thread.archivedAt,
            pinnedAt: thread.pinnedAt,
            sectionId: thread.sectionId,
            isUnread,
            status: thread.status,
          },
          projectName: projects.get(thread.projectId) ?? null,
          task:
            task === null
              ? null
              : {
                  key: task.key,
                  title: task.title,
                  crumbs: buildCrumbs(task.id, taskById),
                },
          model,
          environmentName: thread.environmentName,
          host:
            thread.environmentHostId === null
              ? null
              : (hostsById.get(thread.environmentHostId) ?? null),
          branch,
          stage: stageCard.stage,
          stands: stageCard.stands,
          lastMessage,
          slonk: await readSlonk(slonkRef, plane, slonkInFlight, now, signal),
          indicator: indicators.get(thread.id) ?? null,
        };
      },
    );

    if (signal.aborted) return;
    const liveIds = new Set(threadList.map((thread) => thread.id));
    for (const cache of [lastMessage, attentionAt, modelCache]) {
      for (const key of cache.keys()) {
        if (!liveIds.has(key)) cache.delete(key);
      }
    }
    for (const [key, entry] of slonkCache) {
      if (now - entry.at > 10 * SLOW_EVERY_MS) slonkCache.delete(key);
    }

    const next = buildSnapshot(
      buildMachineViews(hosts, stats, statsErrors, cards),
      cards,
      plane !== null,
    );
    const { generatedAt: _ignored, ...payload } = next;
    const nextFingerprint = JSON.stringify(payload);
    if (nextFingerprint !== fingerprint) {
      fingerprint = nextFingerprint;
      snapshot = { ...next, generatedAt: now };
      bb.rpc.experimental_invalidate([SNAPSHOT_TAG]);
    }
  }

  bb.rpc.register(dashboardRpcContract, {
    snapshot: () => snapshot,
    githubActions: () => githubActions,
  });

  // The producer lives only while somebody watches the snapshot read.
  bb.rpc.experimental_whileWatched("snapshot", ({}, signal) => {
    const loop = async () => {
      while (!signal.aborted) {
        const started = Date.now();
        let tick = TICK_MS;
        try {
          tick = Number((await settings.get()).pollIntervalMs) || TICK_MS;
          await refresh(started, signal);
        } catch (error) {
          if (signal.aborted) return;
          bb.log.warn(
            `dashboard refresh failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        if (signal.aborted) return;
        const elapsed = Date.now() - started;
        try {
          await sleep(Math.max(500, tick - elapsed), undefined, { signal });
        } catch (error) {
          if (!signal.aborted) throw error;
        }
      }
    };
    return loop();
  });

  bb.rpc.experimental_whileWatched("githubActions", async ({}, signal) => {
    githubActionsWatch = signal;
    try {
      while (!signal.aborted) {
        const started = Date.now();
        const { githubExtraRepositories } = await settings.get();
        let discoveryFailed = false;
        const projectRemoteUrls = await bb.sdk.projects.list().then(
          (list) => list.map((project) => project.gitRemoteUrl),
          () => {
            discoveryFailed = true;
            return [];
          },
        );
        if (signal.aborted) return;
        const repositories = githubRepositories(projectRemoteUrls, githubExtraRepositories);
        const { runs, failedRepositories, requests } = await readActiveGithubRuns(repositories, signal);
        if (signal.aborted) return;
        githubActions = { runs, failedRepositories, discoveryFailed, checkedAt: Date.now() };
        bb.rpc.experimental_invalidate([GITHUB_ACTIONS_TAG]);
        const allReadsFailed = repositories.length > 0 && failedRepositories.length === repositories.length;
        const interval = Math.max(
          GITHUB_ACTIONS_TICK_MS,
          requests * 1000,
          allReadsFailed ? SLOW_EVERY_MS : 0,
        );
        await sleep(Math.max(500, interval - (Date.now() - started)), undefined, { signal });
      }
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      if (githubActionsWatch === signal) {
        githubActions = emptyGithubActions;
        githubActionsWatch = null;
      }
    }
  });

  bb.log.info("loaded");
}

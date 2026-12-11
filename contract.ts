// Shared wire contracts between the host entry, the server and the app bundle.
// Type-only for the app: a Git install has no SDK to resolve runtime imports,
// so the app imports this file for its zod schemas at bundle time.
import { z } from "zod";
import type { PluginThreadActionTarget } from "@get-bb/plugin-sdk";

export const memorySchema = z
  .object({
    usedBytes: z.number().int().nonnegative(),
    totalBytes: z.number().int().nonnegative(),
  })
  .strict();

export const hostStatsSchema = z
  .object({
    sampledAt: z.number(),
    /** Per-core busy fraction, 0..1, in core index order. */
    cores: z.array(z.number().min(0).max(1)).max(1024),
    /** Busy fraction across all cores, 0..1. */
    cpu: z.number().min(0).max(1),
    ram: memorySchema,
    /** null when the platform reports no swap. */
    swap: memorySchema.nullable(),
    disk: memorySchema,
  })
  .strict();
export type HostStats = z.infer<typeof hostStatsSchema>;

export const hostStatsContract = {
  sample: {
    input: z.object({}).strict(),
    output: hostStatsSchema,
  },
} as const;

export const machineViewSchema = z
  .object({
    hostId: z.string(),
    name: z.string(),
    online: z.boolean(),
    stats: hostStatsSchema.nullable(),
    /** Why stats are missing; null when stats are fresh. */
    statsError: z.string().nullable(),
    runningThreads: z.number(),
    openThreads: z.number(),
    /** Key-or-title bullets for the machine's busy threads. */
    busyThreads: z.array(z.string()),
  })
  .strict();
export type MachineView = z.infer<typeof machineViewSchema>;

export const threadStageSchema = z.enum([
  "planning",
  "developing",
  "testing",
  "reviewing",
  "merging",
  "deploying",
  "done",
  "blocked",
]);
export type ThreadStage = z.infer<typeof threadStageSchema>;

export const threadStateSchema = z.enum([
  "running",
  "waiting",
  "finished",
  "error",
]);
export type ThreadState = z.infer<typeof threadStateSchema>;

export const taskRefSchema = z
  .object({
    key: z.string(),
    title: z.string(),
    /** Parent chain, root first; empty for a top-level task. */
    crumbs: z.array(z.string().max(200)).max(8),
  })
  .strict();

export const slonkFlowSchema = z
  .object({
    issueKey: z.string(),
    issueUrl: z.string(),
    /** State names in flow order. */
    states: z.array(z.string().max(80)).max(100),
    /** Index of the issue's current state; -1 when unknown. */
    currentIndex: z.number(),
  })
  .strict();

export type SlonkFlow = z.infer<typeof slonkFlowSchema>;

// Keep in sync with thread-status-card lib/indicator.ts.
export const INDICATOR_KINDS = [
  "error",
  "needs-user",
  "working",
  "waiting",
  "queued",
  "done",
  "accepted",
] as const;

// The colour lands in a CSS variable, so only plain oklch() gets through.
const indicatorColorSchema = z.string().max(48).regex(/^oklch\([\d. ]+\)$/);

/** Thread status colour resolved by the thread-status-card plugin. */
export const threadIndicatorSchema = z
  .object({
    kind: z.enum(INDICATOR_KINDS),
    label: z.string().max(40),
    detail: z.string().max(80),
    color: z.object({ light: indicatorColorSchema, dark: indicatorColorSchema }).strict(),
  })
  .strict();
export type ThreadIndicator = z.infer<typeof threadIndicatorSchema>;

const threadActionTargetSchema = z.object({
  projectId: z.string(),
  parentThreadId: z.string().nullable(),
  parentNotifications: z.enum(["auto", "stuck", "off"]),
  archivedAt: z.number().nullable(),
  pinnedAt: z.number().nullable(),
  sectionId: z.string().nullable(),
  isUnread: z.boolean(),
  status: z.enum(["pending", "idle", "starting", "active", "stopping", "error"]),
}).strict() satisfies z.ZodType<Omit<PluginThreadActionTarget, "id" | "environment">>;

export const threadCardSchema = z
  .object({
    threadId: z.string(),
    title: z.string(),
    state: threadStateSchema,
    needsAttention: z.boolean(),
    actionTarget: threadActionTargetSchema,
    createdAt: z.number(),
    projectName: z.string().nullable(),
    task: taskRefSchema.nullable(),
    model: z.string().nullable(),
    environmentName: z.string().nullable(),
    host: z.object({ id: z.string(), name: z.string() }).strict().nullable(),
    branch: z.string().nullable(),
    stage: threadStageSchema.nullable(),
    stands: z
      .array(z.object({ name: z.string().max(40), done: z.boolean() }).strict())
      .max(20),
    lastMessage: z
      .object({
        role: z.enum(["agent", "user"]),
        text: z.string().max(400),
        at: z.number().nullable(),
      })
      .strict()
      .nullable(),
    slonk: slonkFlowSchema.nullable(),
    /** null without thread-status-card or when its answer did not validate. */
    indicator: threadIndicatorSchema.nullable(),
  })
  .strict();
export type ThreadCard = z.infer<typeof threadCardSchema>;

export const snapshotSchema = z
  .object({
    generatedAt: z.number(),
    machines: z.array(machineViewSchema),
    threads: z.array(threadCardSchema),
    /** The configuration required to enable Plane lookups is present. */
    slonkEnabled: z.boolean(),
  })
  .strict();
export type Snapshot = z.infer<typeof snapshotSchema>;

export const SNAPSHOT_TAG = "dashboard:snapshot";
export const GITHUB_ACTIONS_TAG = "dashboard:github-actions";

const githubActionProgressSchema = z.object({
  completed: z.number().int().nonnegative(),
  total: z.number().int().positive(),
}).strict().refine(({ completed, total }) => completed <= total);

const githubActionRunSchema = z.object({
  id: z.number().int().positive(),
  repository: z.string(),
  workflow: z.string().nullable(),
  branch: z.string().nullable(),
  startedAt: z.iso.datetime({ offset: true }).nullable(),
  url: z.url({ protocol: /^https$/, hostname: /^github\.com$/ }),
  progress: githubActionProgressSchema.nullable(),
}).strict();
export type GitHubActionRun = z.infer<typeof githubActionRunSchema>;

const githubActionsSnapshotSchema = z.object({
  checkedAt: z.number().nullable(),
  runs: z.array(githubActionRunSchema),
  failedRepositories: z.array(z.string()),
  discoveryFailed: z.boolean(),
}).strict();
export type GitHubActionsSnapshot = z.infer<typeof githubActionsSnapshotSchema>;

export const dashboardRpcContract = {
  snapshot: {
    input: z.object({}).strict(),
    output: snapshotSchema,
    tags: () => [SNAPSHOT_TAG],
  },
  githubActions: {
    input: z.object({}).strict(),
    output: githubActionsSnapshotSchema,
    tags: () => [GITHUB_ACTIONS_TAG],
  },
} as const;

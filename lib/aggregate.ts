// Pure snapshot assembly: the server feeds it SDK/Plane reads, tests feed it
// fixtures. No I/O here.
import type {
  HostStats,
  MachineView,
  Snapshot,
  ThreadCard,
  ThreadStage,
  ThreadState,
} from "../contract";

export interface HostInput {
  id: string;
  name: string;
  online: boolean;
}

export interface ThreadInput {
  id: string;
  title: string;
  createdAt: number;
  busy: boolean;
  state: ThreadState;
  needsAttention: boolean;
  actionTarget: ThreadCard["actionTarget"];
  projectName: string | null;
  task: ThreadCard["task"];
  model: string | null;
  environmentName: string | null;
  host: ThreadCard["host"];
  branch: string | null;
  stage: ThreadStage | null;
  stands: { name: string; done: boolean }[];
  lastMessage: ThreadCard["lastMessage"];
  slonk: ThreadCard["slonk"];
  indicator: ThreadCard["indicator"];
}

const BUSY_BULLETS = 3;

export function buildMachineViews(
  hosts: readonly HostInput[],
  stats: ReadonlyMap<string, HostStats | null>,
  statsErrors: ReadonlyMap<string, string>,
  threads: readonly ThreadInput[],
): MachineView[] {
  return hosts.map((host) => {
    const own = threads.filter((thread) => thread.host?.id === host.id);
    const busy = own.filter((thread) => thread.busy);
    return {
      hostId: host.id,
      name: host.name,
      online: host.online,
      stats: stats.get(host.id) ?? null,
      statsError: statsErrors.get(host.id) ?? null,
      runningThreads: busy.length,
      openThreads: own.length,
      busyThreads: busy
        .slice(0, BUSY_BULLETS)
        .map((thread) => thread.task?.key ?? thread.title),
    };
  });
}

export function buildSnapshot(
  machines: readonly MachineView[],
  threads: readonly ThreadInput[],
  slonkEnabled: boolean,
): Snapshot {
  return {
    generatedAt: Date.now(),
    machines: [...machines],
    threads: [...threads]
      .sort((a, b) =>
        Number(b.needsAttention) - Number(a.needsAttention) || b.createdAt - a.createdAt,
      )
      .map((thread): ThreadCard => {
        const { busy: _busy, id, ...card } = thread;
        return { ...card, threadId: id };
      }),
    slonkEnabled,
  };
}

/** Root-first breadcrumb chain, excluding the task itself. */
export function buildCrumbs(
  taskId: string,
  byId: ReadonlyMap<string, { id: string; title: string; parentTaskId: string | null }>,
): string[] {
  const crumbs: string[] = [];
  let cursor = byId.get(taskId)?.parentTaskId ?? null;
  const seen = new Set<string>([taskId]);
  while (cursor !== null && !seen.has(cursor) && crumbs.length < 8) {
    const parent = byId.get(cursor);
    if (parent === undefined) break;
    crumbs.unshift(parent.title.slice(0, 200));
    seen.add(cursor);
    cursor = parent.parentTaskId;
  }
  return crumbs;
}

interface TimelineRow {
  role?: unknown;
  text?: unknown;
  content?: unknown;
  at?: unknown;
  createdAt?: unknown;
  children?: unknown;
}

function rowText(row: TimelineRow): string | null {
  if (typeof row.text === "string" && row.text.trim() !== "") return row.text;
  if (typeof row.content === "string" && row.content.trim() !== "") {
    return row.content;
  }
  return null;
}

function rowRole(row: TimelineRow): "agent" | "user" | null {
  if (row.role === "assistant" || row.role === "agent") return "agent";
  if (row.role === "user") return "user";
  return null;
}

function rowAt(row: TimelineRow): number | null {
  const value = row.at ?? row.createdAt;
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

/** Last human-or-agent message of a timeline window, newest row last. */
export function extractLastMessage(
  rows: readonly unknown[],
): ThreadCard["lastMessage"] {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index] as TimelineRow;
    if (row === null || typeof row !== "object") continue;
    const role = rowRole(row);
    const text = rowText(row);
    if (role !== null && text !== null) {
      return { role, text: text.slice(0, 400), at: rowAt(row) };
    }
    const children = row.children;
    if (Array.isArray(children)) {
      const nested = extractLastMessage(children);
      if (nested !== null) return nested;
    }
  }
  return null;
}

interface CardMetadata {
  status?: unknown;
  deploys?: unknown;
}

const STAGES: readonly ThreadStage[] = [
  "planning",
  "developing",
  "testing",
  "reviewing",
  "merging",
  "deploying",
  "done",
  "blocked",
];

/** The thread-status-card payload lives in thread plugin metadata. */
export function readStageCard(metadata: unknown): {
  stage: ThreadStage | null;
  stands: { name: string; done: boolean }[];
} {
  const card = (metadata ?? {}) as CardMetadata;
  const stage = STAGES.includes(card.status as ThreadStage)
    ? (card.status as ThreadStage)
    : null;
  const stands = Array.isArray(card.deploys)
    ? card.deploys.slice(0, 20).flatMap((entry) => {
        if (typeof entry !== "object" || entry === null) return [];
        const stand = entry as { name?: unknown; done?: unknown };
        return typeof stand.name === "string"
          ? [{ name: stand.name.slice(0, 40), done: stand.done === true }]
          : [];
      })
    : [];
  return { stage, stands };
}

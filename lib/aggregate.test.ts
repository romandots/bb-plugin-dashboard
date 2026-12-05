import { describe, expect, it } from "vitest";
import type { ThreadCard } from "../contract";
import {
  buildCrumbs,
  buildMachineViews,
  buildSnapshot,
  extractLastMessage,
  readStageCard,
} from "./aggregate";
import { threadInput } from "./fixtures";

describe("buildCrumbs", () => {
  it("walks the parent chain root first and stops on cycles", () => {
    const byId = new Map([
      ["a", { id: "a", title: "A", parentTaskId: null }],
      ["b", { id: "b", title: "B", parentTaskId: "a" }],
      ["c", { id: "c", title: "C", parentTaskId: "b" }],
      ["loop", { id: "loop", title: "Loop", parentTaskId: "loop" }],
    ]);
    expect(buildCrumbs("c", byId)).toEqual(["A", "B"]);
    expect(buildCrumbs("a", byId)).toEqual([]);
    expect(buildCrumbs("loop", byId)).toEqual([]);
  });
});

describe("extractLastMessage", () => {
  it("takes the newest conversation row, descending into turn children", () => {
    const rows = [
      { kind: "conversation", role: "user", text: "first", createdAt: 1 },
      {
        kind: "turn",
        children: [
          { kind: "conversation", role: "assistant", text: "inside turn", createdAt: 2 },
        ],
      },
      { kind: "system", something: "else" },
    ];
    expect(extractLastMessage(rows)).toEqual({
      role: "agent",
      text: "inside turn",
      at: 2,
    });
  });

  it("returns null when nothing talks", () => {
    expect(extractLastMessage([{ kind: "system" }])).toBeNull();
  });
});

describe("readStageCard", () => {
  it("reads status and stands from thread-status-card metadata", () => {
    expect(
      readStageCard({
        status: "reviewing",
        deploys: [{ name: "stage", done: true }, { name: "prod", done: false }],
      }),
    ).toEqual({
      stage: "reviewing",
      stands: [
        { name: "stage", done: true },
        { name: "prod", done: false },
      ],
    });
    expect(readStageCard({ status: "nonsense" })).toEqual({
      stage: null,
      stands: [],
    });
    expect(readStageCard(null)).toEqual({ stage: null, stands: [] });
  });
});

describe("buildSnapshot", () => {
  it("puts attention first and sorts each group by newest creation time", () => {
    const working = threadInput({ id: "thr_working", createdAt: 30, state: "running" });
    const idle = threadInput({ id: "thr_idle", createdAt: 40, state: "finished" });
    const waiting = threadInput({ id: "thr_waiting", createdAt: 10, state: "waiting", needsAttention: true });
    const unread = threadInput({ id: "thr_unread", createdAt: 20, state: "finished", needsAttention: true });
    const snapshot = buildSnapshot([], [working, waiting, idle, unread], false);
    expect(snapshot.threads.map((card) => card.threadId)).toEqual([
      "thr_unread",
      "thr_waiting",
      "thr_idle",
      "thr_working",
    ]);
  });

  it("drops host-only fields from cards", () => {
    const snapshot = buildSnapshot([], [threadInput()], false);
    const [card] = snapshot.threads as [ThreadCard & Record<string, unknown>];
    expect(card).not.toHaveProperty("busy");
    expect(card).not.toHaveProperty("hostId");
  });
});

describe("buildMachineViews", () => {
  it("counts running/open threads and bullets busy ones", () => {
    const views = buildMachineViews(
      [{ id: "host_1", name: "box", online: true }],
      new Map(),
      new Map(),
      [
        threadInput({ id: "thr_a", busy: true, task: { key: "T-1", title: "x", crumbs: [] } }),
        threadInput({ id: "thr_b", busy: false }),
      ],
    );
    expect(views[0]).toMatchObject({
      runningThreads: 1,
      openThreads: 2,
      busyThreads: ["T-1"],
      stats: null,
    });
  });
});

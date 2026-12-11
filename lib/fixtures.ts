import type { Snapshot } from "../contract";
import {
  buildMachineViews,
  buildSnapshot,
  type ThreadInput,
} from "./aggregate";

export function threadInput(overrides: Partial<ThreadInput> = {}): ThreadInput {
  return {
    id: "thr_1",
    title: "Fix the flaky test",
    createdAt: 1000,
    busy: true,
    state: "running",
    needsAttention: false,
    actionTarget: {
      projectId: "project_1",
      parentThreadId: null,
      parentNotifications: "auto",
      archivedAt: null,
      pinnedAt: null,
      sectionId: null,
      isUnread: false,
      status: "active",
    },
    projectName: "Backend",
    task: null,
    model: "claude-opus-4-5",
    environmentName: "backend-api",
    host: { id: "host_1", name: "MacPook Jr" },
    branch: "feature/BACKEND-128-login-rate-limit",
    stage: "developing",
    stands: [],
    lastMessage: null,
    slonk: null,
    indicator: null,
    ...overrides,
  };
}

export function fixtureSnapshot(): Snapshot {
  const waiting = threadInput({
    id: "thr_2",
    title: "Waiting thread",
    createdAt: 2000,
    state: "waiting",
    needsAttention: true,
    slonk: {
      issueKey: "BACKEND-128",
      issueUrl: "https://plane.example.com/agents/browse/BACKEND-128",
      states: ["Backlog", "Analysis", "Development", "Done"],
      currentIndex: 2,
    },
  });
  const machines = buildMachineViews(
    [{ id: "host_1", name: "MacPookJr", online: true }],
    new Map([
      [
        "host_1",
        {
          sampledAt: 1,
          cores: [0.1, 0.9],
          cpu: 0.5,
          ram: { usedBytes: 10 * 1024 ** 3, totalBytes: 16 * 1024 ** 3 },
          swap: null,
          disk: { usedBytes: 227 * 1024 ** 3, totalBytes: 228 * 1024 ** 3 },
        },
      ],
    ]),
    new Map(),
    [threadInput(), waiting],
  );
  return buildSnapshot(machines, [threadInput(), waiting], true);
}

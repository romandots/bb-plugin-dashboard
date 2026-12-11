// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot, type RenderSlotOptions } from "@get-bb/plugin-sdk/testing/app";
import { dashboardRpcContract, GITHUB_ACTIONS_TAG, type GitHubActionRun } from "./contract";
import { fixtureSnapshot } from "./lib/fixtures";

const app = await loadPluginApp(() => import("./app"));

afterEach(cleanup);

type DashboardSlotOptions = RenderSlotOptions<typeof dashboardRpcContract>;

const checkedAt = Date.parse("2026-12-04T12:03:04Z");
const emptyActions = { checkedAt, runs: [], failedRepositories: [], discoveryFailed: false };
const actionRun = {
  id: 304,
  repository: "example/example-repo",
  workflow: "Run tests",
  branch: "main",
  startedAt: "2026-12-04T12:00:00Z",
  url: "https://github.com/example/example-repo/actions/runs/304",
  progress: null,
};

function renderDashboard({ rpc, ...options }: Omit<DashboardSlotOptions, "rpc"> & {
  rpc?: Partial<DashboardSlotOptions["rpc"]>;
}) {
  return renderSlot(
    { component: app.navPanels[0]!.component },
    { subPath: "" },
    {
      sdk: { system: { config: vi.fn().mockResolvedValue({ primaryHostId: "host_1" }) } },
      experimental_rpcContract: dashboardRpcContract,
      rpc: { snapshot: async () => fixtureSnapshot(), githubActions: async () => emptyActions, ...rpc },
      ...options,
    },
  );
}

describe("registration", () => {
  it("exposes the dashboard nav panel", () => {
    const [panel] = app.navPanels;
    expect(panel).toMatchObject({ id: "dashboard", path: "dashboard" });
  });
});

describe("panel", () => {
  it("opens a GitHub run and updates the live count while collapsed", async () => {
    let runs = [actionRun];
    const slot = renderDashboard({
      rpc: { githubActions: async () => ({ ...emptyActions, runs }) },
      openUrl: () => true,
    });
    const heading = await screen.findByRole("button", { name: "GitHub Actions 1" });
    const run = screen.getByRole("link", { name: /Run tests/ });
    expect(heading.getAttribute("aria-expanded")).toBe("true");
    expect(run.getAttribute("href")).toBe(actionRun.url);
    expect(within(run).getByText("example/example-repo · main")).toBeTruthy();
    expect(within(run).getByText("3m 4s")).toBeTruthy();
    fireEvent.click(run);
    expect(slot.inspection.navigateCalls).toEqual([
      expect.objectContaining({ method: "openUrl", url: actionRun.url }),
    ]);

    fireEvent.click(heading);
    expect(heading.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("link", { name: /Run tests/ })).toBeNull();

    runs = [];
    await slot.behavior.experimental_invalidateRpc([GITHUB_ACTIONS_TAG]);
    const empty = await screen.findByRole("button", { name: "GitHub Actions 0" });
    expect(empty.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(empty);
    expect(screen.getByText("No running workflows.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Run tests/ })).toBeNull();
  });

  it("shows available GitHub runs alongside discovery and repository warnings", async () => {
    renderDashboard({ rpc: { githubActions: async () => ({
      ...emptyActions,
      runs: [actionRun],
      discoveryFailed: true,
      failedRepositories: ["example/unavailable"],
    }) } });
    expect(await screen.findByRole("link", { name: /Run tests/ })).toBeTruthy();
    expect(screen.getByText("Could not discover GitHub repositories from bb projects.")).toBeTruthy();
    expect(screen.getByText("Could not check runs for example/unavailable.")).toBeTruthy();
  });

  it("updates completed jobs and keeps the run link when progress is unavailable", async () => {
    let progress: GitHubActionRun["progress"] = { completed: 0, total: 8 };
    const slot = renderDashboard({ rpc: { githubActions: async () => ({
      ...emptyActions,
      runs: [{ ...actionRun, progress }],
    }) } });

    const bar = await screen.findByRole("progressbar", { name: "Jobs completed for Run tests" });
    expect(bar.getAttribute("aria-valuenow")).toBe("0");
    expect(bar.getAttribute("aria-valuemax")).toBe("8");
    expect(screen.getByText("0/8 jobs completed")).toBeTruthy();

    progress = { completed: 7, total: 8 };
    await slot.behavior.experimental_invalidateRpc([GITHUB_ACTIONS_TAG]);
    expect(await screen.findByText("7/8 jobs completed")).toBeTruthy();
    expect(bar.getAttribute("aria-valuenow")).toBe("7");

    progress = null;
    await slot.behavior.experimental_invalidateRpc([GITHUB_ACTIONS_TAG]);
    await waitFor(() => expect(screen.queryByRole("progressbar")).toBeNull());
    expect(screen.getByRole("link", { name: /Run tests/ }).getAttribute("href")).toBe(actionRun.url);
  });

  it("keeps an unavailable count distinct from zero after collapsing GitHub Actions", async () => {
    renderDashboard({ rpc: { githubActions: async () => ({
      ...emptyActions,
      failedRepositories: ["example/unavailable"],
    }) } });
    const heading = await screen.findByRole("button", { name: /GitHub Actions —/ });
    fireEvent.click(heading);
    expect(heading.getAttribute("aria-expanded")).toBe("false");
    expect(within(heading).getByRole("img", { name: "GitHub Actions data unavailable" })).toBeTruthy();
    expect(screen.queryByText("No running workflows.")).toBeNull();
  });

  it("keeps the fleet visible when GitHub Actions cannot load", async () => {
    renderDashboard({ rpc: { githubActions: async () => { throw new Error("GitHub CLI failed"); } } });
    expect(await screen.findByText("Could not load GitHub Actions runs.")).toBeTruthy();
    expect(await screen.findByRole("region", { name: "Machine MacPookJr" })).toBeTruthy();
    expect(screen.queryByText("No running workflows.")).toBeNull();
    expect(screen.queryByText("GitHub CLI failed")).toBeNull();
  });

  it("renders the model chip and host icons in the footer", async () => {
    const snapshot = fixtureSnapshot();
    const model = "qwen-token-plan-individual/qwen3.8-flash";
    const slot = renderDashboard({
      rpc: { snapshot: async () => ({
        ...snapshot,
        threads: snapshot.threads.map((thread) => thread.threadId === "thr_1"
          ? { ...thread, model }
          : { ...thread, model: null, host: { id: "host_2", name: "Remote box" } }),
      }) },
    });
    expect(await screen.findByRole("region", { name: "Machine MacPookJr" })).toBeTruthy();
    const localIcon = await screen.findByRole("img", { name: "Local machine — MacPook Jr" });
    const modelChip = screen.getByTitle(`Model: ${model}`);
    expect(modelChip.textContent).toBe("qwen3.8-flash");
    expect(modelChip.contains(localIcon)).toBe(true);
    expect(modelChip.closest("footer")).toBeTruthy();
    expect(localIcon.querySelector('[data-icon="Laptop"]')).toBeTruthy();
    const remoteIcon = screen.getByRole("img", { name: "Remote machine — Remote box" });
    expect(remoteIcon.querySelector('[data-icon="Cloud"]')).toBeTruthy();
    expect(remoteIcon.closest("footer")?.textContent).toBe("");
    expect(slot.inspection.sdkCalls.map((call) => call.method)).toEqual(["system.config"]);
    expect(
      screen.getByRole("button", { name: /Open BACKEND-128 in slonk/ }),
    ).toBeTruthy();
    const cards = screen.getAllByRole("button", { name: /Open thread/ });
    expect(cards).toHaveLength(2);
    expect(cards[0]?.getAttribute("aria-label")).toContain("Waiting thread");
  });

  it("highlights both pending requests and unread results, and dims only idle text", async () => {
    const snapshot = fixtureSnapshot();
    const running = snapshot.threads.find((thread) => thread.state === "running")!;
    renderDashboard({ rpc: { snapshot: async () => ({
        ...snapshot,
        threads: [
          ...snapshot.threads,
          { ...running, threadId: "thr_idle", title: "Idle thread", state: "finished" },
          {
            ...running, threadId: "thr_unread", title: "Unread result", state: "finished",
            needsAttention: true, actionTarget: { ...running.actionTarget, isUnread: true },
          },
        ],
    }) } });
    await screen.findByRole("button", { name: "Open thread Waiting thread" });
    const card = (title: string) => screen.getByRole("button", { name: `Open thread ${title}` }).closest("article")!;
    const waiting = card("Waiting thread");
    expect(waiting.classList.contains("border-[3px]")).toBe(true);
    expect(within(waiting).getByRole("img", { name: "Waiting for you" })).toBeTruthy();
    const unread = card("Unread result");
    expect(unread.classList.contains("border-[3px]")).toBe(true);
    expect(within(unread).getByRole("img", { name: "Finished" })).toBeTruthy();
    const idle = card("Idle thread");
    expect(idle.classList.contains("border-0")).toBe(true);
    expect(idle.classList.contains("bg-transparent")).toBe(true);
    expect(idle.classList.contains("opacity-70")).toBe(false);
    const working = card("Fix the flaky test");
    expect(working.classList.contains("border")).toBe(true);
    expect(working.classList.contains("bg-transparent")).toBe(true);
    const attentionBorder = "[border-color:light-dark(color-mix(in_oklab,var(--border),var(--foreground)_40%),color-mix(in_oklab,var(--border),var(--foreground)_72%))]";
    expect(waiting.classList.contains(attentionBorder)).toBe(true);
    expect(unread.classList.contains(attentionBorder)).toBe(true);
    expect(working.classList.contains("border-border")).toBe(true);
  });

  it("draws the status strip only for cards with an indicator", async () => {
    const snapshot = fixtureSnapshot();
    const color = { light: "oklch(0.74 0.11 95)", dark: "oklch(0.80 0.10 95)" };
    renderDashboard({ rpc: { snapshot: async () => ({
      ...snapshot,
      threads: snapshot.threads.map((thread) => thread.threadId === "thr_1"
        ? { ...thread, indicator: { kind: "waiting" as const, label: "Waiting", detail: "1 thread", color } }
        : thread),
    }) } });
    const card = (title: string) =>
      screen.getByRole("button", { name: `Open thread ${title}` }).closest("article")!;
    await screen.findByRole("button", { name: "Open thread Fix the flaky test" });
    const striped = card("Fix the flaky test");
    expect(striped.style.getPropertyValue("--dashboard-status-color")).toBe(
      `light-dark(${color.light}, ${color.dark})`,
    );
    expect(striped.classList.contains("before:absolute")).toBe(true);
    expect(striped.classList.contains("before:-top-px")).toBe(true);
    expect(striped.title).toBe("Waiting — 1 thread");
    expect(within(striped).getByText("Status: Waiting — 1 thread").classList.contains("sr-only")).toBe(true);
    const plain = card("Waiting thread");
    expect(plain.style.getPropertyValue("--dashboard-status-color")).toBe("");
    expect(plain.classList.contains("before:absolute")).toBe(false);
    expect(plain.title).toBe("");
  });

  it.each([
    { source: "current Slonk column", stage: "testing", index: 2, expected: "Development" },
    { source: "Slonk without a native stage", stage: null, index: 2, expected: "Development" },
    { source: "native stage without a current Slonk column", stage: "reviewing", index: -1, expected: "reviewing" },
    { source: "native stage without Slonk", stage: "developing", index: null, expected: "developing" },
  ] as const)("shows the $source in the header", async ({ stage, index, expected }) => {
    const snapshot = fixtureSnapshot();
    const thread = snapshot.threads[0]!;
    renderDashboard({ rpc: { snapshot: async () => ({
      ...snapshot,
      threads: [{ ...thread, stage, slonk: index === null ? null : { ...thread.slonk!, currentIndex: index } }],
    }) } });

    const title = await screen.findByRole("button", { name: `Open thread ${thread.title}` });
    expect(within(title.closest("header")!).getByTitle(expected).textContent).toBe(expected);
    if (index !== null) {
      const stepper = screen.getByRole("button", { name: /Open BACKEND-128 in slonk/ });
      expect(stepper.textContent).toBe("Slonk · BACKEND-128");
    }
  });

  it("opens the thread only from its title and opens the issue from the slonk stepper", async () => {
    const slot = renderDashboard({ rpc: { snapshot: async () => fixtureSnapshot() } });
    const waiting = await screen.findByRole("button", {
      name: /Open thread Waiting thread/,
    });
    expect(waiting.textContent).toContain("Waiting thread");
    fireEvent.click(waiting.closest("article")!);
    fireEvent.click(within(waiting.closest("header")!).getByTitle("Development"));
    expect(slot.inspection.navigateCalls).toEqual([]);
    fireEvent.click(waiting);
    await waitFor(() =>
      expect(slot.inspection.navigateCalls).toEqual([
        expect.objectContaining({ method: "toThread", threadId: "thr_2" }),
      ]),
    );
    fireEvent.click(screen.getByRole("button", { name: /Open BACKEND-128 in slonk/ }));
    await waitFor(() =>
      expect(slot.inspection.navigateCalls).toEqual([
        expect.objectContaining({ method: "toThread", threadId: "thr_2" }),
        expect.objectContaining({
          method: "openUrl",
          url: "https://plane.example.com/agents/browse/BACKEND-128",
        }),
      ]),
    );
  });

  it("runs bb's native archive action for the card without opening the thread", async () => {
    const archive = vi.fn<(threadId: string) => Promise<void>>().mockResolvedValue(undefined);
    const slot = renderDashboard({
      rpc: { snapshot: async () => fixtureSnapshot() },
      threadActions: (thread) => [{
        key: "bb--core/archive",
        pluginId: "bb--core",
        group: "4_lifecycle",
        action: { label: "Archive", icon: "Archive", run: () => archive(thread.id) },
      }],
    });
    const title = await screen.findByRole("button", { name: "Open thread Waiting thread" });
    const archiveButton = within(title.closest("article")!).getByRole("button", { name: /Archive/ });
    expect(within(archiveButton.closest("footer")!).getByTitle("Model: claude-opus-4-5")).toBeTruthy();
    fireEvent.click(archiveButton);
    await waitFor(() => expect(archive).toHaveBeenCalledExactlyOnceWith("thr_2"));
    expect(slot.inspection.navigateCalls).toEqual([]);
  });

  it("explains why slonk flow is hidden when Plane is not configured", async () => {
    const snapshot = fixtureSnapshot();
    renderDashboard({ rpc: { snapshot: async () => ({
        ...snapshot,
        slonkEnabled: false,
        threads: snapshot.threads.map((thread) => ({ ...thread, slonk: null })),
    }) } });
    expect(await screen.findByText(/Slonk flow requires.*API key/)).toBeTruthy();
  });
});

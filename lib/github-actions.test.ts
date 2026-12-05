import { experimental_execHostFile } from "@get-bb/plugin-sdk/process";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  extraGithubRepositoriesSchema,
  githubRepositories,
  readActiveGithubRuns,
} from "./github-actions";

vi.mock("@get-bb/plugin-sdk/process", () => ({ experimental_execHostFile: vi.fn() }));

const execHostFile = vi.mocked(experimental_execHostFile);

beforeEach(() => execHostFile.mockReset());

describe("GitHub repositories", () => {
  it("normalizes configured GitHub remotes and deduplicates additional repositories", () => {
    expect(githubRepositories([
      null,
      "https://github.com/Owner/Dashboard.git",
      "git@github.com:Owner/Actions.git",
      "ssh://git@github.com:22/Owner/Jobs.git",
      "ssh://git@ssh.github.com:443/Owner/SSH-over-HTTPS.git",
      "ssh://git@ssh.github.com.example:443/Owner/Other.git",
      "git@gitlab.com:Owner/Other.git",
      "https://github.com.example/Owner/Other.git",
      "https://github.com/Owner/repo/extra",
    ], "owner/DASHBOARD, owner/Frontend\nowner/Actions")).toEqual([
      "owner/actions", "owner/dashboard", "owner/frontend", "owner/jobs", "owner/ssh-over-https",
    ]);
  });

  it("validates additional repository names", () => {
    for (const value of ["", "owner/ml.jobs, owner/app\nowner/api-repo"]) {
      expect(extraGithubRepositoriesSchema.safeParse(value).success).toBe(true);
    }
    for (const value of ["org/../user", "org/..", "org/repo#tag", "--repo", "other.tld/org/repo"]) {
      expect(extraGithubRepositoriesSchema.safeParse(value).success).toBe(false);
    }
    expect(extraGithubRepositoriesSchema.safeParse(" ".repeat(2_001)).success).toBe(false);
  });
});

function run(id: number, runStartedAt: string, status = "in_progress") {
  return {
    id,
    name: "CI",
    head_branch: "develop",
    run_started_at: runStartedAt,
    status,
    html_url: "https://example.com/untrusted-url",
  };
}

const runWithAttempt = {
  ...run(20, "2026-12-04T13:00:00Z"),
  run_attempt: 2,
};

function mockRunList(workflowRuns: unknown[]) {
  execHostFile.mockResolvedValueOnce({ stdout: JSON.stringify([{ workflow_runs: workflowRuns }]), stderr: "" });
}

function mockJobPages(pages: unknown[]) {
  execHostFile.mockResolvedValueOnce({ stdout: JSON.stringify(pages), stderr: "" });
}

describe("GitHub Actions reads", () => {
  it("collects all pages, filters inactive runs and links to canonical run URLs", async () => {
    const older = run(10, "2026-12-04T13:00:00Z");
    const newer = { ...run(20, "2026-12-04T13:01:00Z"), head_branch: null };
    execHostFile.mockResolvedValueOnce({
      stdout: JSON.stringify([
        { workflow_runs: [older, run(30, "2026-12-04T13:02:00Z", "completed")] },
        { workflow_runs: [older, newer] },
      ]),
      stderr: "",
    });
    const { signal } = new AbortController();
    const result = await readActiveGithubRuns(["owner/repo"], signal);

    expect(execHostFile).toHaveBeenCalledWith("gh", [
      "api", "--hostname", "github.com", "--method", "GET", "--paginate", "--slurp",
      "repos/owner/repo/actions/runs?status=in_progress&per_page=100",
    ], expect.objectContaining({ signal, timeout: expect.any(Number), maxBuffer: expect.any(Number) }));
    expect(execHostFile).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      failedRepositories: [],
      requests: 2,
      runs: [
        {
          id: 20, repository: "owner/repo", workflow: "CI", branch: null,
          startedAt: "2026-12-04T13:01:00Z", url: "https://github.com/owner/repo/actions/runs/20",
          progress: null,
        },
        {
          id: 10, repository: "owner/repo", workflow: "CI", branch: "develop",
          startedAt: "2026-12-04T13:00:00Z", url: "https://github.com/owner/repo/actions/runs/10",
          progress: null,
        },
      ],
    });
  });

  it("distinguishes empty results, malformed data and failed reads", async () => {
    execHostFile.mockResolvedValueOnce({ stdout: '[{"workflow_runs":[]}]', stderr: "" });
    execHostFile.mockResolvedValueOnce({ stdout: '[{"unexpected":[]}]', stderr: "" });
    execHostFile.mockRejectedValueOnce(new Error("GitHub rejected the request"));
    const result = await readActiveGithubRuns([
      "owner/empty", "owner/malformed", "owner/unavailable", "owner/../bad",
    ], new AbortController().signal);
    expect(execHostFile).toHaveBeenCalledTimes(3);
    expect(result).toEqual({ runs: [], failedRepositories: ["owner/malformed", "owner/unavailable"], requests: 3 });
  });

  it("keeps active runs with absent workflow names or start times", async () => {
    execHostFile.mockResolvedValueOnce({
      stdout: JSON.stringify([{ workflow_runs: [
        { id: 20, head_branch: "develop", status: "in_progress" },
        { ...run(10, "2026-12-04T13:00:00+01:00"), name: null },
        { ...run(40, "2026-12-04T13:00:00Z"), run_started_at: null },
      ] }]),
      stderr: "",
    });

    const result = await readActiveGithubRuns(["owner/repo"], new AbortController().signal);
    expect(result.failedRepositories).toEqual([]);
    expect(result.runs.map(({ id, workflow, startedAt }) => ({ id, workflow, startedAt }))).toEqual([
      { id: 10, workflow: null, startedAt: "2026-12-04T13:00:00+01:00" },
      { id: 40, workflow: "CI", startedAt: null },
      { id: 20, workflow: null, startedAt: null },
    ]);
  });

  it("counts all completed jobs once across pages from the current attempt", async () => {
    mockRunList([runWithAttempt]);
    mockJobPages([
      { total_count: 4, jobs: [
        { id: 1, status: "completed", conclusion: "failure" },
        { id: 2, status: "queued", conclusion: null },
      ] },
      { total_count: 4, jobs: [
        { id: 2, status: "queued", conclusion: null },
        { id: 3, status: "completed", conclusion: "skipped" },
        { id: 4, status: "in_progress", conclusion: null },
      ] },
    ]);

    const result = await readActiveGithubRuns(["owner/repo"], new AbortController().signal);
    expect(execHostFile).toHaveBeenNthCalledWith(2, "gh", [
      "api", "--hostname", "github.com", "--method", "GET", "--paginate", "--slurp",
      "repos/owner/repo/actions/runs/20/attempts/2/jobs?per_page=100",
    ], expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(result.failedRepositories).toEqual([]);
    expect(result.runs[0]?.progress).toEqual({ completed: 2, total: 4 });
    expect(result.requests).toBe(3);
  });

  it("keeps the newest attempt when a later page repeats an older attempt", async () => {
    execHostFile.mockResolvedValueOnce({
      stdout: JSON.stringify([
        { workflow_runs: [runWithAttempt] },
        { workflow_runs: [{ ...runWithAttempt, run_attempt: 1 }] },
      ]),
      stderr: "",
    });
    mockJobPages([{ total_count: 1, jobs: [{ id: 1, status: "in_progress" }] }]);

    const result = await readActiveGithubRuns(["owner/repo"], new AbortController().signal);
    expect(execHostFile).toHaveBeenCalledTimes(2);
    expect(execHostFile.mock.calls[1]?.[1]).toContain(
      "repos/owner/repo/actions/runs/20/attempts/2/jobs?per_page=100",
    );
    expect(result.runs).toMatchObject([{ id: runWithAttempt.id, progress: { completed: 0, total: 1 } }]);
  });

  it.each([
    { reason: "empty reports", pages: [{ total_count: 0, jobs: [] }] },
    { reason: "incomplete pagination", pages: [{ total_count: 3, jobs: [{ id: 1, status: "completed" }] }] },
    { reason: "changing totals", pages: [
      { total_count: 2, jobs: [{ id: 1, status: "completed" }] },
      { total_count: 3, jobs: [{ id: 2, status: "queued" }] },
    ] },
    { reason: "conflicting duplicate jobs", pages: [
      { total_count: 1, jobs: [{ id: 1, status: "in_progress" }] },
      { total_count: 1, jobs: [{ id: 1, status: "completed" }] },
    ] },
  ])("retains the run without progress on $reason", async ({ pages }) => {
    mockRunList([runWithAttempt]);
    mockJobPages(pages);

    const result = await readActiveGithubRuns(["owner/repo"], new AbortController().signal);
    expect(result.failedRepositories).toEqual([]);
    expect(result.runs).toMatchObject([{ id: runWithAttempt.id, progress: null }]);
  });

  it("retains the run and its link when reading jobs fails", async () => {
    mockRunList([runWithAttempt]);
    execHostFile.mockRejectedValueOnce(new Error("GitHub rejected the jobs request"));

    const result = await readActiveGithubRuns(["owner/repo"], new AbortController().signal);
    expect(result.failedRepositories).toEqual([]);
    expect(result.runs).toMatchObject([{
      id: runWithAttempt.id, url: "https://github.com/owner/repo/actions/runs/20", progress: null,
    }]);
  });

  it("skips execution when a watcher is already aborted", async () => {
    const signal = AbortSignal.abort();
    await expect(readActiveGithubRuns(["owner/repo"], signal)).rejects.toHaveProperty("name", "AbortError");
    expect(execHostFile).not.toHaveBeenCalled();
  });
});

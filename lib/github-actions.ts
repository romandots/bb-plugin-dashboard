import { experimental_execHostFile as execHostFile } from "@get-bb/plugin-sdk/process";
import { z } from "zod";
import type { GitHubActionRun } from "../contract";

const REPOSITORY_NAME = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/(?!\.{1,2}$)[a-z0-9_.-]{1,100}$/i;
const GITHUB_REMOTE = /^(?:https:\/\/(?:[^/?#@\s]+@)?github\.com(?::443)?\/|ssh:\/\/(?:git@)?(?:github\.com(?::22)?|ssh\.github\.com:443)\/|git@github\.com:)([^/?#\s]+\/[^/?#\s]+)\/?$/i;
const MAX_PARALLEL_READS = 3;
const PAGE_SIZE = 100;
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const READ_TIMEOUT_MS = 8_000;

const workflowRunSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().nullable().optional(),
  head_branch: z.string().nullable(),
  run_started_at: z.iso.datetime({ offset: true }).nullable().optional(),
  run_attempt: z.number().int().positive().nullish(),
  status: z.string(),
});

const workflowPagesSchema = z.array(z.object({
  workflow_runs: z.array(workflowRunSchema).max(PAGE_SIZE),
})).min(1);

const jobPageSchema = z.object({
  total_count: z.number().int().nonnegative(),
  jobs: z.array(z.object({
    id: z.number().int().positive(),
    status: z.string(),
  })).max(PAGE_SIZE),
});
const jobPagesSchema = z.array(jobPageSchema).min(1);

interface WorkflowRunAttempt {
  run: GitHubActionRun;
  attempt: number | null;
}

interface PollCost {
  requests: number;
}

export const extraGithubRepositoriesSchema = z.string().max(2_000).refine(
  (value) => splitRepositories(value).every((repo) => REPOSITORY_NAME.test(repo)),
  "Enter GitHub repositories as owner/repo, separated by commas or spaces.",
);

function splitRepositories(value: string): string[] {
  return value.split(/[,\s]+/).filter(Boolean);
}

export function githubRepositories(
  projectRemoteUrls: readonly (string | null)[],
  extraRepositories: string,
): string[] {
  const repositories = new Set<string>();
  for (const remote of projectRemoteUrls) {
    const repository = remote?.trim().match(GITHUB_REMOTE)?.[1]?.replace(/\.git$/i, "");
    if (repository && REPOSITORY_NAME.test(repository)) repositories.add(repository.toLowerCase());
  }
  for (const repository of splitRepositories(extraRepositories)) {
    if (REPOSITORY_NAME.test(repository)) repositories.add(repository.toLowerCase());
  }
  return [...repositories].sort();
}

async function readGitHubPages(endpoint: string, signal: AbortSignal, cost: PollCost): Promise<unknown> {
  cost.requests += 1;
  const { stdout } = await execHostFile("gh", [
    "api",
    "--hostname", "github.com",
    "--method", "GET",
    "--paginate", "--slurp",
    endpoint,
  ], {
    signal,
    timeout: READ_TIMEOUT_MS,
    maxBuffer: MAX_RESPONSE_BYTES,
  });
  const pages: unknown = JSON.parse(stdout);
  if (Array.isArray(pages)) cost.requests += Math.max(0, pages.length - 1);
  return pages;
}

async function readRepository(repository: string, signal: AbortSignal, cost: PollCost): Promise<WorkflowRunAttempt[]> {
  const pages = workflowPagesSchema.parse(await readGitHubPages(
    `repos/${repository}/actions/runs?status=in_progress&per_page=${PAGE_SIZE}`,
    signal,
    cost,
  ));
  const runs = new Map<number, WorkflowRunAttempt>();
  for (const page of pages) {
    for (const run of page.workflow_runs) {
      if (run.status !== "in_progress") continue;
      const attempt = run.run_attempt ?? null;
      if ((runs.get(run.id)?.attempt ?? 0) > (attempt ?? 0)) continue;
      runs.set(run.id, {
        attempt,
        run: {
          id: run.id,
          repository,
          workflow: run.name ?? null,
          branch: run.head_branch,
          startedAt: run.run_started_at ?? null,
          url: `https://github.com/${repository}/actions/runs/${run.id}`,
          progress: null,
        },
      });
    }
  }
  return [...runs.values()];
}

async function readRunProgress(
  run: GitHubActionRun,
  attempt: number,
  signal: AbortSignal,
  cost: PollCost,
): Promise<GitHubActionRun["progress"]> {
  const pages = jobPagesSchema.parse(await readGitHubPages(
    `repos/${run.repository}/actions/runs/${run.id}/attempts/${attempt}/jobs?per_page=${PAGE_SIZE}`,
    signal,
    cost,
  ));
  const total = pages[0].total_count;
  if (total === 0) return null;
  const jobs = new Map<number, boolean>();
  for (const page of pages) {
    if (page.total_count !== total) return null;
    for (const job of page.jobs) {
      const completed = job.status === "completed";
      const previous = jobs.get(job.id);
      if (previous !== undefined && previous !== completed) return null;
      jobs.set(job.id, completed);
    }
  }
  if (jobs.size !== total) return null;
  const completed = [...jobs.values()].filter(Boolean).length;
  return { completed, total };
}

export async function readActiveGithubRuns(
  repositories: readonly string[],
  signal: AbortSignal,
): Promise<{ runs: GitHubActionRun[]; failedRepositories: string[]; requests: number }> {
  signal.throwIfAborted();
  const validRepositories = repositories.filter((repository) => REPOSITORY_NAME.test(repository));
  const attempts: WorkflowRunAttempt[] = [];
  const failedRepositories: string[] = [];
  const cost: PollCost = { requests: 0 };
  for (let offset = 0; offset < validRepositories.length; offset += MAX_PARALLEL_READS) {
    const batch = validRepositories.slice(offset, offset + MAX_PARALLEL_READS);
    const results = await Promise.allSettled(batch.map((repo) => readRepository(repo, signal, cost)));
    signal.throwIfAborted();
    for (const [index, result] of results.entries()) {
      if (result.status === "fulfilled") {
        attempts.push(...result.value);
      } else {
        failedRepositories.push(batch[index]);
      }
    }
  }
  attempts.sort(({ run: a }, { run: b }) => {
    const aStarted = a.startedAt === null ? Number.MIN_SAFE_INTEGER : Date.parse(a.startedAt);
    const bStarted = b.startedAt === null ? Number.MIN_SAFE_INTEGER : Date.parse(b.startedAt);
    return bStarted - aStarted || b.id - a.id;
  });
  const progressReads = attempts.flatMap(({ run, attempt }) => attempt === null ? [] : [{ run, attempt }]);
  if (progressReads.length > 0) {
    const progressSignal = AbortSignal.any([signal, AbortSignal.timeout(READ_TIMEOUT_MS)]);
    for (let offset = 0; offset < progressReads.length && !progressSignal.aborted; offset += MAX_PARALLEL_READS) {
      const batch = progressReads.slice(offset, offset + MAX_PARALLEL_READS);
      const results = await Promise.allSettled(batch.map(({ run, attempt }) => readRunProgress(run, attempt, progressSignal, cost)));
      signal.throwIfAborted();
      for (const [index, result] of results.entries()) {
        if (result.status === "fulfilled") batch[index].run.progress = result.value;
      }
    }
  }
  return { runs: attempts.map(({ run }) => run), failedRepositories, requests: cost.requests };
}

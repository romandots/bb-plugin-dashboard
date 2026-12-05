import { useId, useState } from "react";
import {
  experimental_Icon as Icon,
  experimental_useRpcQuery,
  UrlLink,
} from "@get-bb/plugin-sdk/app";
import { dashboardRpcContract } from "../contract";

function elapsedTime(startedAt: string | null, checkedAt: number): string {
  if (startedAt === null) return "—";
  const start = Date.parse(startedAt);
  const seconds = Math.max(0, Math.floor((checkedAt - start) / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds % 60}s`;
  return `${seconds}s`;
}

export function GitHubActionsPanel() {
  const contentId = useId();
  const [expanded, setExpanded] = useState(true);
  const query = experimental_useRpcQuery({
    contract: dashboardRpcContract,
    method: "githubActions",
    input: {},
  });
  const data = query.data;
  const checkedAt = data?.checkedAt ?? null;
  const failed = query.error != null;
  const incomplete = data?.discoveryFailed || (data?.failedRepositories.length ?? 0) > 0;
  const runCount = failed || checkedAt === null || (incomplete && data?.runs.length === 0)
    ? null
    : data?.runs.length;

  return (
    <section className="min-w-0 rounded-lg border border-border">
      <button
        type="button"
        className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium text-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        aria-controls={contentId}
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
      >
        <Icon
          name="ChevronDown"
          className={`size-4 shrink-0 text-muted-foreground ${expanded ? "" : "-rotate-90"}`}
          aria-hidden="true"
        />
        GitHub Actions
        <span className="rounded-full bg-muted px-1.5 text-xs tabular-nums text-muted-foreground">
          {runCount ?? "—"}
        </span>
        {failed || incomplete ? (
          <span role="img" aria-label="GitHub Actions data unavailable" title="GitHub Actions data may be incomplete">
            <Icon name="AlertTriangle" className="size-3.5 text-warning-text" aria-hidden="true" />
          </span>
        ) : null}
      </button>

      <div id={contentId} hidden={!expanded} className="border-t border-border">
        {failed ? (
          <p className="px-3 py-2 text-xs text-destructive-text">Could not load GitHub Actions runs.</p>
        ) : data === undefined || checkedAt === null ? (
          <p className="px-3 py-2 text-xs text-muted-foreground">Checking GitHub Actions…</p>
        ) : (
          <>
            {data.discoveryFailed ? (
              <p className="px-3 py-2 text-xs text-warning-text">Could not discover GitHub repositories from bb projects.</p>
            ) : null}
            {data.failedRepositories.length > 0 ? (
              <p className="px-3 py-2 text-xs wrap-anywhere text-warning-text">
                Could not check runs for {data.failedRepositories.join(", ")}.
              </p>
            ) : null}
            {data.runs.length === 0 && !incomplete ? (
              <p className="px-3 py-2 text-xs text-muted-foreground">No running workflows.</p>
            ) : null}
            {data.runs.length > 0 ? (
              <ul className="divide-y divide-border px-3">
                {data.runs.map((run) => {
                  const workflow = run.workflow ?? `Workflow run #${run.id}`;
                  const { progress } = run;
                  return (
                    <li key={`${run.repository}:${run.id}`}>
                      <UrlLink
                        href={run.url}
                        className="group grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-sm py-2 focus-visible:outline-2 focus-visible:outline-ring"
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium text-foreground group-hover:underline" title={workflow}>
                            {workflow}
                          </span>
                          <span className="block truncate text-xs text-muted-foreground" title={run.branch ?? run.repository}>
                            {run.repository}{run.branch ? ` · ${run.branch}` : ""}
                          </span>
                        </span>
                        <span className="flex items-center gap-2 text-xs tabular-nums text-muted-foreground">
                          {elapsedTime(run.startedAt, checkedAt)}
                          <Icon name="ExternalLink" className="size-3.5" aria-hidden="true" />
                        </span>
                      </UrlLink>
                      {progress === null ? null : (
                        <div className="flex min-w-0 items-center gap-2 pb-2">
                          <span
                            role="progressbar"
                            aria-label={`Jobs completed for ${workflow}`}
                            aria-valuemin={0}
                            aria-valuenow={progress.completed}
                            aria-valuemax={progress.total}
                            aria-valuetext={`${progress.completed}/${progress.total} jobs completed`}
                            className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-muted"
                          >
                            <span
                              className="block h-full rounded-full bg-primary"
                              style={{ width: `${(progress.completed / progress.total) * 100}%` }}
                            />
                          </span>
                          <span aria-hidden="true" className="shrink-0 text-xs tabular-nums text-muted-foreground">
                            {progress.completed}/{progress.total} jobs completed
                          </span>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}

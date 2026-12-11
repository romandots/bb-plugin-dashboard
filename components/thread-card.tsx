import { memo, type CSSProperties } from "react";
import {
  experimental_Icon as Icon,
  experimental_useThreadActions,
  useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import type { ThreadCard as ThreadCardModel } from "../contract";

const ARCHIVE_OPTIONS = { keys: ["bb--core/archive"] } as const;

const STATE_ICON = {
  running: {
    name: "Play",
    className: "text-success motion-safe:animate-pulse",
    label: "Running",
  },
  waiting: {
    name: "CircleQuestion",
    className: "text-warning-text",
    label: "Waiting for you",
  },
  finished: {
    name: "CircleCheck",
    className: "text-muted-foreground",
    label: "Finished",
  },
  error: {
    name: "AlertTriangle",
    className: "text-destructive-text",
    label: "Error",
  },
};

function SlonkStepper({
  flow,
  navigate,
}: {
  flow: NonNullable<ThreadCardModel["slonk"]>;
  navigate: ReturnType<typeof useBbNavigate>;
}) {
  return (
    <button
      type="button"
      title={`Open ${flow.issueKey} in slonk`}
      aria-label={`Open ${flow.issueKey} in slonk`}
      className="mt-2 flex w-full cursor-pointer flex-col gap-1 rounded-xs text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      onClick={() => navigate.openUrl(flow.issueUrl)}
    >
      <span className="w-full truncate text-xs text-muted-foreground/[var(--dashboard-text-opacity)]">
        Slonk · {flow.issueKey}
      </span>
      <span className="flex w-full gap-1" aria-hidden="true">
        {flow.states.map((state, index) => (
          <span
            key={`${index}:${state}`}
            title={state}
            className={`h-2 min-w-0 flex-1 rounded-full ${
              index === flow.currentIndex
                ? "bg-success"
                : index < flow.currentIndex
                  ? "bg-muted-foreground/50"
                  : "border border-border bg-transparent"
            }`}
          />
        ))}
      </span>
    </button>
  );
}

export const ThreadCard = memo(function ThreadCard({
  thread,
  primaryHostId,
}: {
  thread: ThreadCardModel;
  primaryHostId: string | null;
}) {
  const navigate = useBbNavigate();
  const [archiveEntry] = experimental_useThreadActions(
    { id: thread.threadId, ...thread.actionTarget, environment: null },
    ARCHIVE_OPTIONS,
  );
  const archive = archiveEntry?.action;
  const state = STATE_ICON[thread.state];
  const idle = !thread.needsAttention && (thread.state === "finished" || thread.state === "error");
  const taskTitle = thread.task === null
    ? thread.title
    : [...thread.task.crumbs, thread.task.title].join(" → ");
  const stage = thread.slonk?.states[thread.slonk.currentIndex] || thread.stage;
  const environment = [thread.environmentName, thread.branch].filter(Boolean).join(" · ");
  const isLocal = thread.host?.id === primaryHostId;
  const hostLabel = thread.host !== null && primaryHostId !== null
    ? `${isLocal ? "Local" : "Remote"} machine — ${thread.host.name}`
    : null;
  const hasModelChip = Boolean(thread.model) || hostLabel !== null;
  const { indicator } = thread;
  const statusText = indicator === null
    ? null
    : [indicator.label, indicator.detail].filter(Boolean).join(" — ");
  // A 3 px status strip over the top border; offset by the border width so
  // it covers the border instead of sitting under it.
  const strip = indicator === null
    ? ""
    : `before:absolute before:h-[3px] before:rounded-t-lg before:[background-color:var(--dashboard-status-color)] ${
        thread.needsAttention
          ? "before:-inset-x-[3px] before:-top-[3px]"
          : idle
            ? "before:inset-x-0 before:top-0"
            : "before:-inset-x-px before:-top-px"
      }`;

  return (
    <article
      className={`relative flex min-w-0 flex-col items-start rounded-lg text-left ${
        thread.needsAttention
          ? `border-[3px] p-[calc(var(--spacing)*3-2px)]
             [border-color:light-dark(color-mix(in_oklab,var(--border),var(--foreground)_40%),color-mix(in_oklab,var(--border),var(--foreground)_72%))]
             [background-color:light-dark(color-mix(in_oklab,var(--background),white_40%),color-mix(in_oklab,var(--background),white_14%))]`
          : idle
            ? "border-0 border-border bg-transparent p-[calc(var(--spacing)*3+1px)]"
            : "border border-border bg-transparent p-3"
      } ${idle ? "[--dashboard-text-opacity:70%]" : "[--dashboard-text-opacity:100%]"} ${strip}`}
      style={indicator === null
        ? undefined
        : { "--dashboard-status-color": `light-dark(${indicator.color.light}, ${indicator.color.dark})` } as CSSProperties}
      title={statusText ?? undefined}
    >
      {statusText === null ? null : <span className="sr-only">{`Status: ${statusText}`}</span>}
      <span
        className="absolute -left-2 -top-2 flex size-5 items-center justify-center rounded-full bg-background"
        role="img"
        aria-label={state.label}
        title={state.label}
      >
        <Icon name={state.name} className={`size-4 ${state.className}`} aria-hidden="true" />
      </span>
      <header className="flex w-full items-start justify-between gap-2">
        <button
          type="button"
          className="min-w-0 cursor-pointer rounded-xs text-left text-sm font-medium wrap-anywhere text-foreground/[var(--dashboard-text-opacity)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          aria-label={`Open thread ${thread.title}`}
          onClick={() => navigate.toThread(thread.threadId)}
        >
          {thread.task === null ? null : (
            <><span className="font-semibold">{thread.task.key}</span>{" · "}</>
          )}
          {taskTitle}
        </button>
        {stage === null ? null : (
          <span
            className="max-w-[42%] shrink-0 truncate rounded border border-border px-1.5 text-xs text-muted-foreground/[var(--dashboard-text-opacity)]"
            title={stage}
          >
            {stage}
          </span>
        )}
      </header>

      {thread.projectName === null ? null : (
        <div className="mt-0.5 max-w-full truncate text-xs text-muted-foreground/[var(--dashboard-text-opacity)]">{thread.projectName}</div>
      )}

      {environment === "" ? null : (
        <p className="mt-1 wrap-anywhere text-xs text-muted-foreground/[var(--dashboard-text-opacity)]">{environment}</p>
      )}

      {thread.stands.length === 0 ? null : (
        <div className="mt-1 flex flex-wrap gap-1">
          {thread.stands.map((stand) => (
            <span
              key={stand.name}
              className={`rounded px-1.5 text-xs ${
                stand.done
                  ? "bg-success/15 text-success-foreground/[var(--dashboard-text-opacity)]"
                  : "bg-muted text-muted-foreground/[var(--dashboard-text-opacity)]"
              }`}
            >
              {stand.name}
              {stand.done ? " ✓" : ""}
            </span>
          ))}
        </div>
      )}

      {thread.lastMessage === null ? null : (
        <p className="mt-2 line-clamp-2 wrap-anywhere text-xs text-muted-foreground/[var(--dashboard-text-opacity)]">
          <span className="font-semibold">
            {thread.lastMessage.role === "agent" ? "agent:" : "user:"}
          </span>{" "}
          {thread.lastMessage.text}
        </p>
      )}

      {thread.slonk === null ? null : (
        <SlonkStepper flow={thread.slonk} navigate={navigate} />
      )}

      {hasModelChip || archive !== undefined ? (
        <footer className="mt-auto flex w-full items-center gap-2 pt-2">
          {hasModelChip ? (
            <span
              className="flex min-w-0 items-center gap-1 rounded-full border border-border bg-muted px-1.5 py-0.5 text-[10px] leading-4"
              title={thread.model ? `Model: ${thread.model}` : undefined}
            >
              {hostLabel === null ? null : (
                <span role="img" aria-label={hostLabel} title={hostLabel} className="flex shrink-0 text-muted-foreground">
                  <Icon name={isLocal ? "Laptop" : "Cloud"} className="size-3.5" aria-hidden="true" />
                </span>
              )}
              {thread.model ? (
                <span className="truncate text-foreground/[var(--dashboard-text-opacity)]">
                  {thread.model.split("/").at(-1)}
                </span>
              ) : null}
            </span>
          ) : null}
          {archive === undefined ? null : (
            <button
              type="button"
              className="ml-auto flex shrink-0 cursor-pointer items-center gap-1 rounded-sm px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-default disabled:opacity-50"
              aria-label={`${archive.label} thread ${thread.title}`}
              disabled={archive.disabled}
              onClick={() => void archive.run()}
            >
              <Icon name={archive.icon} className="size-3.5" aria-hidden="true" />
              <span className="opacity-[var(--dashboard-text-opacity)]">{archive.label}</span>
            </button>
          )}
        </footer>
      ) : null}
    </article>
  );
});

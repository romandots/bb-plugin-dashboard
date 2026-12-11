# bb-plugin-dashboard

Fleet overview for bb with enrolled machines, active GitHub Actions runs, and
open threads.

## What it shows

- **Machine cards** show CPU, RAM, Swap and Disk usage, plus running and open
  thread counts. The CPU ring shows average load and core count at the center.
  Each segment shows the load of one core or, above 16 cores, a group of cores.
  Hover over a segment to see its core range and load. Offline hosts render
  dimmed.
- **Thread cards** that need attention come first. Within each group, cards
  are ordered by creation time, newest first. The board uses three columns
  when there is room, switching to two or one on narrower panels.
  Idle cards have no border and text at 70% opacity. Working cards have a
  1 px border. Both use a transparent background. Cards that need attention
  have a lighter background and a 3 px border. That border is darker than the
  regular border in light mode and lighter in dark mode. The dashboard uses
  the same rule as **Ждут вас** in Project Cards. Pending requests, unread
  threads and failed queued sends all need attention. Text on working and
  highlighted cards is fully opaque.
  The top-left corner shows one of four labeled status icons, **Running**,
  **Waiting for you**, **Finished**, or **Error**.
  With the Thread Status Card plugin 0.2.0 or later, a 3 px strip along the
  top edge shows the thread's status colour, the same as the bar under the
  thread header. Hover over the card to see the status. Without that plugin
  the cards have no strip.
- Each card shows the project, task breadcrumbs from BB Tasks, environment,
  branch or worktree, task phase, deploy stands, and the latest chat message
  with its author. Select the title to open the thread.
- The bottom-left chip combines the short model name with a **Laptop** icon
  for the primary machine or a **Cloud** icon for a remote machine. Hover over
  the icon to see the machine name.
  **Archive** in the bottom-right corner uses bb's native archive action. When
  **Thread archive confirmation** is enabled, bb asks for confirmation before
  archiving a thread with open children. Use **Undo** in the bb notification to
  restore archived threads.

The top-right chip shows the run phase. For a linked Slonk task with a current
column, it shows that column's name. Other cards use the bb thread phase.

## GitHub Actions

The collapsible panel below machine resources shows `in_progress` workflow
runs. Each row lists the workflow, repository, branch, and elapsed time. Select
a row to open the run on GitHub. The active count stays visible when the panel
is collapsed.

When GitHub returns a complete, nonempty job list for the current attempt,
the row shows a compact progress bar with the number of completed jobs out of
the reported total. It counts every job with status `completed`. The row still
links to the run when job data is unavailable.

The panel picks up repositories from configured GitHub remotes on bb projects.
Add repositories outside that list in **Additional GitHub Actions repositories**
using `owner/repo` entries separated by commas or spaces. For the initial local
setup, use `romandots/tansultant-frontend, romandots/tansultant-backend`.

While Dashboard is open, including when the section is collapsed, runs and job
progress refresh about every 10 seconds. The interval increases with the number
of GitHub API requests, including paginated requests, and when all repository
reads fail. Repository read failures appear in the panel.

## Slonk flow

The flow appears on a thread whose branch names a matching Plane issue, such as
`feature/PROJECT-123-slug`, `fix/PROJECT-123-slug` or `chore/PROJECT-123-slug`.
Completed stages are grey, the current stage is highlighted, and future stages
have outlines. Click the stepper to open the issue in Plane. The board shows a
hint when Plane settings are missing.

## Entry points

- Navigation item `Dashboard` (rail icon / top-list row, reorderable like any
  panel).
- Command palette entry `Dashboard: open the fleet board`, default shortcut
  `Mod+Shift+D` (rebindable in Settings → Keyboard).

## Settings

| Setting | Meaning |
| --- | --- |
| `planeBaseUrl` | Plane REST v1 root, e.g. `https://plane.example.com/api/v1`. |
| `planeToken` | PAT from a Plane account with read access to the relevant issues and states. The PAT inherits the account's permissions and is stored as a server-side secret. |
| `planeWorkspace` | Plane workspace slug. |
| `planeWebUrl` | Optional web root for issue links; defaults to the API base without `/api/v1`. |
| `pollIntervalMs` | Refresh tick, 2000–60000 ms, default 5000. |
| `githubExtraRepositories` | Additional GitHub repositories as comma- or space-separated `owner/repo` entries. |

Set the Plane API URL, token and workspace in the Dashboard plugin's settings to
enable lookups.

## How it works

- `host.ts` — a `bb.host` entry: `stats.sample()` reads per-core CPU deltas
  (`os.cpus()` twice, 500 ms apart), RAM (`os.totalmem/free`), swap
  (`sysctl vm.swapusage` on macOS, `/proc/meminfo` on Linux) and `/` usage
  (`statfs`). Sampling runs on each machine.
- `server.ts` — refreshes machine samples, open threads, BB Tasks links, stage
  and deploy metadata from `thread-status-card`, the latest chat messages and
  Slonk flows. Refresh runs while the `snapshot` RPC has a subscriber. The
  server invalidates the query tag when the snapshot changes.
- `lib/github-actions.ts` reads active runs and jobs for each run's current
  attempt using the GitHub CLI credentials on the bb server. All open
  dashboards share one `githubActions` watcher, independent of the fleet
  watcher. Repository discovery uses the GitHub remotes recorded on bb projects.
- `lib/plane.ts` — uses read-only Plane REST v1 calls to look up an issue directly
  by its branch key and retrieve its project's states in `sequence` order.
- `app.tsx` registers the panel and shortcut. `shell/` and `components/` render
  the board. The card delegates archiving to the `bb--core/archive` thread
  action.

## Development

```
npm install
npx tsc --noEmit
npm test
npx bb plugin build
bb plugin install --yes <this directory>   # or bb plugin reload dashboard
```

import { memo } from "react";
import type { MachineView } from "../contract";

/** Green at idle, red at full load — same scale as bb-plugin-machine-resources. */
const loadColor = (percent: number) =>
  `hsl(${Math.round(120 - 1.2 * Math.min(100, Math.max(0, percent)))} 70% 45%)`;

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  const exp = Math.min(units.length - 1, Math.floor(Math.log2(bytes) / 10));
  const value = bytes / 2 ** (10 * exp);
  return `${value >= 10 || exp === 0 ? Math.round(value) : value.toFixed(1)} ${units[exp]}`;
}

const MAX_SEGMENTS = 16;
const DONUT_SIZE = 84;
const DONUT_CENTER = DONUT_SIZE / 2;
const DONUT_STROKE = 9;
const DONUT_RADIUS = (DONUT_SIZE - DONUT_STROKE) / 2;

function groupCores(cores: readonly number[]) {
  const count = Math.min(cores.length, MAX_SEGMENTS);
  return Array.from({ length: count }, (_, index) => {
    const start = Math.floor(index * cores.length / count);
    const end = Math.floor((index + 1) * cores.length / count);
    const load = cores.slice(start, end).reduce((sum, value) => sum + value, 0);
    return { start, end, load: load / (end - start) };
  });
}

function pointAt(angle: number) {
  return `${DONUT_CENTER + DONUT_RADIUS * Math.cos(angle)} ${DONUT_CENTER + DONUT_RADIUS * Math.sin(angle)}`;
}

function arcPath(start: number, span: number) {
  return `M ${pointAt(start)} A ${DONUT_RADIUS} ${DONUT_RADIUS} 0 ${span > Math.PI ? 1 : 0} 1 ${pointAt(start + span)}`;
}

// Match machine-resources: the filled part and its color both encode CPU load.
function CoreDonut({ cores, cpu }: { cores: readonly number[]; cpu: number }) {
  const turnPerCore = 2 * Math.PI / Math.max(cores.length, 1);
  return (
    <svg
      viewBox={`0 0 ${DONUT_SIZE} ${DONUT_SIZE}`}
      className="h-[84px] w-[84px] shrink-0"
      role="img"
      aria-label={`CPU ${Math.round(cpu * 100)}% across ${cores.length} cores`}
    >
      {groupCores(cores).map(({ start, end, load }) => {
        const angle = start * turnPerCore - Math.PI / 2;
        const span = (end - start) * turnPerCore * 0.82;
        const coreLabel = end === start + 1 ? `Core ${end}` : `Cores ${start + 1}–${end}`;
        return (
          <g key={start} fill="none" strokeWidth={DONUT_STROKE}>
            <title>{`${coreLabel}: ${Math.round(load * 100)}%`}</title>
            <path d={arcPath(angle, span)} className="stroke-muted" />
            {load > 0 ? (
              <path d={arcPath(angle, span * load)} stroke={loadColor(load * 100)} />
            ) : null}
          </g>
        );
      })}
      <text
        x={DONUT_CENTER}
        y={DONUT_CENTER - 14}
        textAnchor="middle"
        dominantBaseline="central"
        className="fill-muted-foreground text-[9px]"
      >
        CPU
      </text>
      <text
        x={DONUT_CENTER}
        y={DONUT_CENTER}
        textAnchor="middle"
        dominantBaseline="central"
        className="fill-foreground text-[15px] font-semibold"
      >
        {Math.round(cpu * 100)}%
      </text>
      <text
        x={DONUT_CENTER}
        y={DONUT_CENTER + 13}
        textAnchor="middle"
        dominantBaseline="central"
        className="fill-muted-foreground text-[8px]"
      >
        {cores.length} {cores.length === 1 ? "core" : "cores"}
      </text>
    </svg>
  );
}

function UsageBar({
  label,
  usedBytes,
  totalBytes,
}: {
  label: string;
  usedBytes: number;
  totalBytes: number;
}) {
  const pct = totalBytes > 0 ? Math.min(100, (usedBytes / totalBytes) * 100) : 0;
  return (
    <div className="grid grid-cols-[2.25rem_minmax(0,1fr)_auto] items-center gap-1.5 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <div
        className="h-2 overflow-hidden rounded-full bg-muted"
        role="meter"
        aria-label={label}
        aria-valuenow={Math.round(pct)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className="h-full rounded-full transition-[width] duration-500"
          style={{ width: `${pct}%`, backgroundColor: loadColor(pct) }}
        />
      </div>
      <span className="whitespace-nowrap tabular-nums text-muted-foreground">
        {formatBytes(usedBytes)} / {totalBytes > 0 ? formatBytes(totalBytes) : "—"}
      </span>
    </div>
  );
}

export const MachineCard = memo(function MachineCard({
  machine,
}: {
  machine: MachineView;
}) {
  return (
    <section
      className={`min-w-0 flex-[1_1_17rem] rounded-lg border border-border p-3 ${
        machine.online ? "" : "opacity-60"
      }`}
      aria-label={`Machine ${machine.name}`}
    >
      <header className="mb-3 flex items-baseline gap-2">
        <span className="text-sm font-semibold text-foreground">
          {machine.name}
        </span>
        {machine.online ? null : (
          <span className="text-xs text-muted-foreground">offline</span>
        )}
      </header>
      {machine.stats === null ? (
        <p className="text-sm text-muted-foreground">
          {machine.statsError === null
            ? "No metrics yet."
            : `No metrics: ${machine.statsError}`}
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <figure className="flex shrink-0 flex-col items-center">
            <CoreDonut cores={machine.stats.cores} cpu={machine.stats.cpu} />
            <figcaption className="mt-1 text-[10px] text-muted-foreground">
              {machine.stats.cores.length > MAX_SEGMENTS ? "Core groups" : "Per-core load"}
            </figcaption>
          </figure>
          <div className="flex min-w-0 flex-[1_1_8rem] flex-col gap-2">
            <UsageBar label="RAM" {...machine.stats.ram} />
            <UsageBar label="Swap" {...(machine.stats.swap ?? { usedBytes: 0, totalBytes: 0 })} />
            <UsageBar label="Disk" {...machine.stats.disk} />
          </div>
        </div>
      )}
      <p className="mt-3 text-sm text-foreground">
        {machine.runningThreads} running / {machine.openThreads} open
      </p>
      {machine.busyThreads.length > 0 ? (
        <ul className="mt-1 flex flex-col gap-0.5 text-xs text-muted-foreground">
          {machine.busyThreads.map((label, index) => (
            <li key={`${index}:${label}`} className="truncate">
              • {label}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
});

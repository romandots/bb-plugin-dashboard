// Host entry: samples this machine's CPU/RAM/swap/disk locally, so the server
// never ships metrics across the wire that the machine itself can read.
import { execFile as execFileCallback } from "node:child_process";
import { readFile, statfs } from "node:fs/promises";
import { cpus, freemem, totalmem, platform } from "node:os";
import { promisify } from "node:util";
import {
  experimental_defineHostEntry,
  type ExperimentalHostRpcContext,
} from "@get-bb/plugin-sdk/host";
import { hostStatsContract, type HostStats } from "./contract";

const SAMPLE_GAP_MS = 500;
const execFile = promisify(execFileCallback);

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

interface CoreTimes {
  idle: number;
  total: number;
}

function readCoreTimes(): CoreTimes[] {
  return cpus().map((core) => {
    const { user, nice, sys, idle, irq } = core.times;
    const idleAll = idle + nice;
    return {
      idle: idleAll,
      total: user + sys + idleAll + irq,
    };
  });
}

function coreUsage(before: CoreTimes[], after: CoreTimes[]): number[] {
  return after.map((next, index) => {
    const prev = before[index];
    if (prev === undefined) return 0;
    const totalDelta = next.total - prev.total;
    if (totalDelta <= 0) return 0;
    const idleDelta = next.idle - prev.idle;
    return clamp01(1 - idleDelta / totalDelta);
  });
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

const UNIT_MULTIPLIERS: Record<string, number> = {
  K: 1024,
  M: 1024 ** 2,
  G: 1024 ** 3,
};

function parseSwapUsage(stdout: string): HostStats["swap"] {
  const total = /total = ([\d.]+)([KMG])/.exec(stdout);
  const used = /used = ([\d.]+)([KMG])/.exec(stdout);
  if (total === null || used === null) return null;
  const totalBytes = Math.round(Number(total[1]) * (UNIT_MULTIPLIERS[total[2] as string] ?? 1));
  const usedBytes = Math.round(Number(used[1]) * (UNIT_MULTIPLIERS[used[2] as string] ?? 1));
  if (totalBytes <= 0) return null;
  return { usedBytes, totalBytes };
}

async function readSwap(): Promise<HostStats["swap"]> {
  if (platform() === "darwin") {
    try {
      const { stdout } = await execFile("/usr/sbin/sysctl", ["-n", "vm.swapusage"]);
      // "swapusage: total = 8192.00M  used = 6144.00M  free = 2048.00M  ..."
      return parseSwapUsage(stdout);
    } catch {
      return null;
    }
  }
  try {
    const stdout = await readFile("/proc/meminfo", "utf8");
    const total = /SwapTotal:\s+(\d+) kB/.exec(stdout);
    const free = /SwapFree:\s+(\d+) kB/.exec(stdout);
    if (total === null || free === null) return null;
    const totalBytes = Number(total[1]) * 1024;
    if (totalBytes <= 0) return null;
    return { usedBytes: totalBytes - Number(free[1]) * 1024, totalBytes };
  } catch {
    return null;
  }
}

async function readDisk(): Promise<HostStats["disk"]> {
  const stats = await statfs("/");
  const totalBytes = Number(stats.blocks) * Number(stats.bsize);
  const freeBytes = Number(stats.bfree) * Number(stats.bsize);
  return { usedBytes: totalBytes - freeBytes, totalBytes };
}

async function sample(signal: AbortSignal): Promise<HostStats> {
  const before = readCoreTimes();
  await sleep(SAMPLE_GAP_MS, signal);
  const after = readCoreTimes();
  const cores = coreUsage(before, after);
  const swap = await readSwap();
  const total = totalmem();
  return {
    sampledAt: Date.now(),
    cores,
    cpu: mean(cores),
    ram: { usedBytes: total - freemem(), totalBytes: total },
    swap,
    disk: await readDisk(),
  };
}

export default experimental_defineHostEntry({
  contract: hostStatsContract,
  handlers: {
    sample: (_input, context: ExperimentalHostRpcContext) =>
      sample(context.signal),
  },
});

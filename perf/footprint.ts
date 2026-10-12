// PERF-2's measure (00 §6, 04 §6): the private footprint of each process, in MB. Chromium reports it on every OS as
// `process_totals.private_footprint_bytes` in a memory-infra trace; macOS `footprint` reports the same thing
// (`phys_footprint`) and is the local fallback. Erasable TypeScript only (the runner uses Node's type stripping).

interface TraceEvent {
  ph?: string;
  pid?: number;
  ts?: number;
  args?: { dumps?: { process_totals?: Record<string, unknown> } };
}

/** Process id → private footprint in MB: the latest dump of each process in `pids` that reports one. */
export function footprintFromTrace(
  trace: readonly unknown[] | { traceEvents: readonly unknown[] },
  pids: readonly number[],
): Record<number, number> {
  const events = (
    Array.isArray(trace) ? trace : (trace as { traceEvents: unknown[] }).traceEvents
  ) as TraceEvent[];
  const wanted = new Set(pids);
  const latest = new Map<number, { ts: number; mb: number }>();
  for (const event of events) {
    if (event.ph !== 'v' || event.pid === undefined || !wanted.has(event.pid)) continue;
    const bytes = event.args?.dumps?.process_totals?.['private_footprint_bytes'];
    if (typeof bytes !== 'string') continue;
    const ts = event.ts ?? 0;
    const previous = latest.get(event.pid);
    if (!previous || previous.ts <= ts) latest.set(event.pid, { ts, mb: parseInt(bytes, 16) / 1024 / 1024 });
  }
  return Object.fromEntries([...latest].map(([pid, { mb }]) => [pid, mb]));
}

const UNIT_MB: Record<string, number> = { B: 1 / 1024 / 1024, KB: 1 / 1024, MB: 1, GB: 1024 };

/** Process id → `phys_footprint` in MB, from the output of macOS `footprint -p <pid>…`. */
export function parsePhysFootprint(text: string): Record<number, number> {
  const result: Record<number, number> = {};
  for (const match of text.matchAll(/\[(\d+)\]: \d+-bit\s+Footprint: ([\d.]+) (B|KB|MB|GB)\b/g))
    result[Number(match[1])] = Number(match[2]) * (UNIT_MB[match[3]!] ?? 0);
  return result;
}

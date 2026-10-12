import { readFileSync } from 'node:fs';

// PERF-2 profiling (#62): the allocator breakdown of every process in a memory-infra trace written by the probe
// (PROBE_TRACE=1): the last detailed dump of each process, its allocators to two levels, in MB. Read-only.
//
//   node perf/memory/trace-summary.ts <file-memory-trace.json> [min MB = 0.5]

interface TraceEvent {
  ph: string;
  pid: number;
  name: string;
  ts: number;
  args?: {
    name?: string;
    labels?: string;
    dumps?: {
      allocators?: Record<string, { attrs?: Record<string, { value: string; units?: string }> }>;
      process_totals?: Record<string, string>;
    };
  };
}

const file = process.argv[2];
if (!file) throw new Error('usage: node perf/memory/trace-summary.ts <file-memory-trace.json> [min MB]');
const minMb = Number(process.argv[3] ?? '0.5');
const raw = JSON.parse(readFileSync(file, 'utf8')) as TraceEvent[] | { traceEvents: TraceEvent[] };
const events = Array.isArray(raw) ? raw : raw.traceEvents;

const names = new Map<number, string>();
for (const event of events)
  if (event.ph === 'M' && (event.name === 'process_name' || event.name === 'process_labels'))
    names.set(
      event.pid,
      [names.get(event.pid), event.args?.name ?? event.args?.labels].filter(Boolean).join(' '),
    );

// Process totals and allocator dumps can arrive in separate events: keep the latest of each.
const footprint = new Map<number, { ts: number; hex: string }>();
for (const event of events) {
  const hex = event.ph === 'v' ? event.args?.dumps?.process_totals?.['private_footprint_bytes'] : undefined;
  if (hex && (footprint.get(event.pid)?.ts ?? -1) < event.ts) footprint.set(event.pid, { ts: event.ts, hex });
}

const lastDump = new Map<number, TraceEvent>();
for (const event of events) {
  if (event.ph !== 'v' || !event.args?.dumps?.allocators) continue;
  const previous = lastDump.get(event.pid);
  if (!previous || previous.ts < event.ts) lastDump.set(event.pid, event);
}

const mbOf = (hex: string | undefined): number => (hex ? parseInt(hex, 16) / 1048576 : 0);
/** Normalises per-instance names (`isolate_0x1234`, `0x5678`) so dumps compare across runs. */
const clean = (name: string): string => name.replace(/0x[0-9a-f]+/gi, '*').replace(/_\d{3,}/g, '_*');

for (const [pid, dump] of lastDump) {
  const allocators = dump.args!.dumps!.allocators!;
  const sums = new Map<string, number>();
  for (const [name, node] of Object.entries(allocators)) {
    const parts = clean(name).split('/');
    if (parts.length > 2) continue;
    const size = node.attrs?.['effective_size']?.value ?? node.attrs?.['size']?.value;
    const key = parts.join('/');
    sums.set(key, (sums.get(key) ?? 0) + mbOf(size));
  }
  console.log(
    `\n== ${names.get(pid) ?? 'process'} [${pid}]  private footprint ${mbOf(footprint.get(pid)?.hex).toFixed(1)} MB`,
  );
  const top = [...sums].filter(([name]) => !name.includes('/'));
  for (const [name, mb] of top.sort((a, b) => b[1] - a[1])) {
    if (mb < minMb) continue;
    console.log(`${mb.toFixed(1).padStart(8)} MB  ${name}`);
    const children = [...sums].filter(([child]) => child.startsWith(`${name}/`)).sort((a, b) => b[1] - a[1]);
    for (const [child, childMb] of children)
      if (childMb >= minMb) console.log(`${childMb.toFixed(1).padStart(16)} MB  ${child}`);
  }
}

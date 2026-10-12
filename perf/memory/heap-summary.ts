import { readFileSync } from 'node:fs';

// PERF-2 profiling (#62): what a V8 heap snapshot holds, by node type and by constructor (self sizes), plus the
// script sources it keeps (the biggest strings that look like code). Read-only.
//
//   node perf/memory/heap-summary.ts <file.heapsnapshot> [top=25]

interface Snapshot {
  snapshot: { meta: { node_fields: string[]; node_types: [string[], ...unknown[]] } };
  nodes: number[];
  strings: string[];
}

const file = process.argv[2];
if (!file) throw new Error('usage: node perf/memory/heap-summary.ts <file.heapsnapshot> [top]');
const top = Number(process.argv[3] ?? '25');
const data = JSON.parse(readFileSync(file, 'utf8')) as Snapshot;
const fields = data.snapshot.meta.node_fields;
const types = data.snapshot.meta.node_types[0];
const width = fields.length;
const at = { type: fields.indexOf('type'), name: fields.indexOf('name'), size: fields.indexOf('self_size') };

const byType = new Map<string, number>();
const byName = new Map<string, { bytes: number; count: number }>();
const bigStrings: { bytes: number; head: string }[] = [];
let total = 0;
for (let i = 0; i < data.nodes.length; i += width) {
  const type = types[data.nodes[i + at.type]!]!;
  const name = data.strings[data.nodes[i + at.name]!] ?? '';
  const size = data.nodes[i + at.size]!;
  total += size;
  byType.set(type, (byType.get(type) ?? 0) + size);
  const key =
    type === 'object' || type === 'native' || type === 'closure'
      ? `${type}:${name.slice(0, 60)}`
      : `(${type})`;
  const entry = byName.get(key) ?? { bytes: 0, count: 0 };
  entry.bytes += size;
  entry.count += 1;
  byName.set(key, entry);
  if ((type === 'string' || type === 'concatenated string') && size > 100_000)
    bigStrings.push({ bytes: size, head: name.slice(0, 80).replace(/\s+/g, ' ') });
}

const mb = (bytes: number): string => `${(bytes / 1048576).toFixed(2)} MB`.padStart(10);
console.log(`${file}\n${mb(total)}  total self size\n\nBy node type:`);
for (const [type, bytes] of [...byType].sort((a, b) => b[1] - a[1])) console.log(`${mb(bytes)}  ${type}`);
console.log(`\nTop ${top} by constructor / kind:`);
for (const [name, { bytes, count }] of [...byName].sort((a, b) => b[1].bytes - a[1].bytes).slice(0, top))
  console.log(`${mb(bytes)}  ${String(count).padStart(7)}  ${name}`);
console.log('\nStrings over 100 KB (script sources, mostly):');
for (const string of bigStrings.sort((a, b) => b.bytes - a.bytes).slice(0, top))
  console.log(`${mb(string.bytes)}  ${string.head}`);

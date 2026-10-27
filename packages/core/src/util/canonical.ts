// Canonical JSON for hashes a plan or an approval binds: the same value always gives the same text. The deploy and
// sites plans keep copies of their own (applets/deploy/changes/hash.ts, applets/sites/branches/job.ts) that can move
// onto this one in their lanes.

/** JSON with every object's keys sorted, at every depth; undefined members are left out, as JSON.stringify does. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item ?? null)).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

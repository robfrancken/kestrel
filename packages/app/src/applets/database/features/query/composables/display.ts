// Numbers and durations as spec 03 §8 writes them: locale grouping ("1,000,000"), "120 ms" or "3.4 s".

const integer = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const seconds = new Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export const formatCount = (n: number): string => integer.format(n);

export function formatDuration(ms: number): string {
  return ms < 1000 ? `${integer.format(Math.round(ms))} ms` : `${seconds.format(ms / 1000)} s`;
}

/** One line of a statement, for lists. */
export function snippet(sql: string, max = 120): string {
  const line = sql.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

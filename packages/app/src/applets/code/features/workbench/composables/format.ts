// Numbers and durations as spec 03 §8 words them ("120 ms", "3.4 s"), in the user's locale.

const integer = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const seconds = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const decimal = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

export function formatDuration(ms: number): string {
  return ms < 1000 ? `${integer.format(Math.round(ms))} ms` : `${seconds.format(ms / 1000)} s`;
}

/** A query's time, which PHP reports to the hundredth of a millisecond. */
export function formatMs(ms: number): string {
  return `${decimal.format(ms)} ms`;
}

export const formatCount = (n: number): string => integer.format(n);

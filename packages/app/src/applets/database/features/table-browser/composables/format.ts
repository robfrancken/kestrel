// Numbers and durations as 03 §8 asks: locale grouping ("1,000,000 rows"), "120 ms" or "3.4 s".

const integer = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const oneDecimal = new Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export const formatCount = (n: number): string => integer.format(n);

export function formatDuration(
  ms: number,
  t: (key: string, params: Record<string, unknown>) => string,
): string {
  return ms < 1000
    ? t('tableBrowser.status.ms', { value: integer.format(ms) })
    : t('tableBrowser.status.seconds', { value: oneDecimal.format(ms / 1000) });
}

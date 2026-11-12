// The test id of a part inside a hand-written composite (UI design pass): the consumer's `data-testid` on the
// composite, then `.<part>`, so every interactive element has one without a prop per part. None without a root id.
export function childTestId(attrs: Record<string, unknown>, part: string): string | undefined {
  const root = attrs['data-testid'];
  return typeof root === 'string' && root !== '' ? `${root}.${part}` : undefined;
}

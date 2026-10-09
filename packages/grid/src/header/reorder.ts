// Column reorder (WP 1.9 item 3): `key` moved to just before or after `target`. Unknown keys change nothing.
export function moveColumn(
  order: readonly string[],
  key: string,
  target: string,
  side: 'before' | 'after',
): string[] {
  if (key === target || !order.includes(key) || !order.includes(target)) return [...order];
  const rest = order.filter((item) => item !== key);
  const at = rest.indexOf(target) + (side === 'after' ? 1 : 0);
  return [...rest.slice(0, at), key, ...rest.slice(at)];
}

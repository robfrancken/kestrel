/** `nginx, cron, redis and 2 more`: the names up to `max`, then how many more there are. */
export const namedList = (names: readonly string[], max: number): string =>
  names.length <= max ? names.join(', ') : `${names.slice(0, max).join(', ')} and ${names.length - max} more`;

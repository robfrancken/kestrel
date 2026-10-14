// net.Socket#connect's arguments, read the way Node reads them (lib/net.js normalizeArgs): the gate checks the
// destination Node will connect to, and the network recorder records it.

export type Args = unknown[];

/** host and port; 'path' for a Unix socket or named pipe; 'invalid' for a port Node itself rejects. */
export function connectTarget(args: Args): { host: string; port: number } | 'path' | 'invalid' {
  const [first, second] = args;
  // net.connect() hands Socket#connect its arguments already normalized, as one array.
  if (Array.isArray(first)) return connectTarget(first as Args);
  let port: unknown;
  let host: unknown;
  if (typeof first === 'object' && first !== null) {
    const options = first as { port?: unknown; host?: unknown; path?: unknown };
    if (options.path) return 'path';
    ({ port, host } = options);
  } else {
    // Node treats a string that isn't a non-negative number as a path.
    if (typeof first === 'string' && !(Number(first) >= 0)) return 'path';
    port = first;
    host = second;
  }
  const number = Number(port);
  if (!Number.isInteger(number) || number < 1 || number > 65_535) return 'invalid';
  return { host: typeof host === 'string' && host !== '' ? host : 'localhost', port: number };
}

import { suiteError } from '@suite/contracts';
import type { ConnectParams } from '@suite/driver-api';

// The fetch hrana-client sends every request through (WP 5.7 plan §2.4). It goes through ConnectParams.fetch, the
// core's egress gate, and only to the base URL's origin: a `base_url` a server names for its stream's next requests
// is refused when it points anywhere else, loopback included (ROB-179). It sends only Hrana 2's pipeline request, a
// POST of JSON: never a Hrana 3 path, whose protobuf answers hrana-client 0.10.0 can't decode safely (the security
// review of #251), even if a later hrana-client starts asking for one. It adds the namespace header and the
// session's abort signal, and caps how much one answer may hold. The token travels as hrana-client's Authorization
// header only. Nothing here logs, and no error carries a URL or a header.

type Fetch = NonNullable<ConnectParams['fetch']>;

/**
 * libsql-server 0.24 picks the namespace from this header only, as base64 without padding; later servers read it
 * first too, before the plain `x-namespace` they added.
 */
const NAMESPACE_HEADER = 'x-namespace-bin';

/** A checked namespace is ASCII (endpoint.ts), so `btoa` encodes it whole. */
const namespaceHeader = (namespace: string): string => btoa(namespace).replace(/=+$/, '');

/** The most one answer may hold: a libSQL server caps a statement's result at 10 MB unless configured otherwise. */
export const MAX_RESPONSE_BYTES = 64 * 1024 * 1024;

const tooLarge = () =>
  suiteError(
    'QUERY_ERROR',
    'The result is larger than 64 MB, the most this connection takes in one response.',
    {
      hint: 'Add a LIMIT, or browse the table, which pages.',
    },
  );

function capped(response: Response): Response {
  if (response.body === null) return response;
  let seen = 0;
  const body = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > MAX_RESPONSE_BYTES) controller.error(tooLarge());
        else controller.enqueue(chunk);
      },
    }),
  );
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

export function hranaFetch(
  fetch: Fetch,
  base: URL,
  namespace: string | null,
  signal: () => AbortSignal | null,
): (request: Request) => Promise<Response> {
  return async (request) => {
    const url = new URL(request.url);
    if (url.origin !== base.origin)
      throw suiteError(
        'CONNECTION_REFUSED',
        'The libSQL server sent this session to another address, which this connection doesn’t allow.',
      );
    if (request.method !== 'POST' || !url.pathname.endsWith('/v2/pipeline'))
      throw suiteError(
        'CONNECTION_REFUSED',
        'This connection speaks only version 2 of the libSQL HTTP protocol, and refused another kind of request.',
      );
    const headers = new Headers(request.headers);
    if (namespace !== null) headers.set(NAMESPACE_HEADER, namespaceHeader(namespace));
    const body = await request.arrayBuffer();
    const current = signal();
    const response = await fetch(url.href, {
      method: 'POST',
      headers,
      body,
      ...(current === null ? {} : { signal: current }),
    });
    return capped(response);
  };
}

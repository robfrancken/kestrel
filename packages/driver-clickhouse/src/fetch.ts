import { suiteError } from '@suite/contracts';
import type { ConnectParams } from '@suite/driver-api';

// The fetch client-web sends every request through (WP 5.5 plan §2.3). It goes through ConnectParams.fetch, the
// core's egress gate, which checks, follows and records every hop, and only to the base URL. It writes the
// Authorization header itself, from the UTF-8 bytes of `user:password`: client-web's own `btoa` throws above U+00FF
// and sends U+0080–U+00FF as Latin-1, so the client never gets the credentials. It caps what one answer may hold: a
// row line at 64 MB (a streamed result may be any size), and an error's body at 1 MiB, because client-web reads an
// error body whole. An answer that isn't ClickHouse's (no exception code, not 2xx: a proxy's page) never reaches the
// client: it becomes an error by its status. Nothing here logs, and no error carries a URL or a header.

type Fetch = NonNullable<ConnectParams['fetch']>;

export interface Credentials {
  user: string;
  password: string;
}

/** The longest line of a streamed answer: one row, or one progress or exception object. */
export const MAX_LINE_BYTES = 64 * 1024 * 1024;
/** How much of an error's body reaches client-web, which reads it whole into a string. */
export const MAX_ERROR_BYTES = 1024 * 1024;

const EXCEPTION_HEADER = 'x-clickhouse-exception-code';
const NEWLINE = 0x0a;

export const lineTooLarge = () =>
  suiteError('QUERY_ERROR', 'A row is larger than 64 MB, the most this connection reads.', {
    hint: 'Select fewer or smaller columns, or cut long values with substring().',
  });

/** `Basic` credentials from the UTF-8 bytes of `user:password`, as ClickHouse reads them. */
export const basicAuth = ({ user, password }: Credentials): string =>
  `Basic ${Buffer.from(`${user}:${password}`, 'utf8').toString('base64')}`;

/** An answer that isn't ClickHouse's own, by its status (spec 02 §3). */
export function httpStatusError(status: number) {
  if (status === 401 || status === 403)
    return suiteError('AUTH_FAILED', 'The ClickHouse server refused the user name or password.', {
      hint: 'Check the user and the password.',
    });
  return suiteError('CONNECTION_REFUSED', `The ClickHouse server answered HTTP ${status}.`, {
    retryable: status >= 500,
  });
}

const withBody = (response: Response, body: ReadableStream<Uint8Array>): Response =>
  new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });

/** Errors the body when one line runs past MAX_LINE_BYTES, counting from the last newline. */
function lineCapped(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  let run = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        const first = chunk.indexOf(NEWLINE);
        const over = first < 0 ? run + chunk.byteLength : run + first;
        run = first < 0 ? over : chunk.byteLength - chunk.lastIndexOf(NEWLINE) - 1;
        if (over > MAX_LINE_BYTES || run > MAX_LINE_BYTES) controller.error(lineTooLarge());
        else controller.enqueue(chunk);
      },
    }),
  );
}

/** The first MAX_ERROR_BYTES of an error's body, then its end: the rest is cancelled, never read. */
function errorCapped(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let seen = 0;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const { done, value } = await reader.read();
        if (done) return controller.close();
        const room = MAX_ERROR_BYTES - seen;
        seen += value.byteLength;
        controller.enqueue(value.byteLength <= room ? value : value.subarray(0, room));
        if (seen < MAX_ERROR_BYTES) return;
        controller.close();
        await reader.cancel();
      },
      cancel: (reason) => reader.cancel(reason),
    },
    { highWaterMark: 0 },
  );
}

async function shaped(response: Response): Promise<Response> {
  const fromServer = response.headers.has(EXCEPTION_HEADER);
  if (!response.ok && !fromServer) {
    await response.body?.cancel().catch(() => undefined);
    throw httpStatusError(response.status);
  }
  if (response.body === null) return response;
  return withBody(response, fromServer ? errorCapped(response.body) : lineCapped(response.body));
}

/** `body`, erroring with `tooLarge()` once more than `maxBytes` have arrived: for answers that are read whole. */
export function totalCapped(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
  tooLarge: () => Error,
): ReadableStream<Uint8Array> {
  let seen = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > maxBytes) controller.error(tooLarge());
        else controller.enqueue(chunk);
      },
    }),
  );
}

const signalOf = (
  own: AbortSignal | null | undefined,
  extra: AbortSignal | null,
): AbortSignal | undefined => {
  const signals = [own, extra].filter((signal): signal is AbortSignal => signal != null);
  return signals.length > 1 ? AbortSignal.any(signals) : signals[0];
};

/**
 * The fetch for client-web. `connecting` gives the connect's signal (its timeout and the caller's cancel) while the
 * driver connects, and null after: each request carries it as well as its own.
 */
export function chFetch(
  fetch: Fetch,
  base: URL,
  connecting: () => AbortSignal | null,
  auth: Credentials,
): typeof globalThis.fetch {
  const authorization = basicAuth(auth);
  return async (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (
      url.origin !== base.origin ||
      url.pathname !== base.pathname ||
      url.username !== '' ||
      url.password !== ''
    )
      throw suiteError(
        'CONNECTION_REFUSED',
        'The ClickHouse client asked for another address, which this connection doesn’t allow.',
      );
    const headers = new Headers(init.headers);
    headers.set('Authorization', authorization);
    const signal = signalOf(init.signal, connecting());
    const response = await fetch(url.href, {
      method: init.method ?? 'POST',
      headers,
      ...(init.body === undefined || init.body === null ? {} : { body: init.body }),
      ...(signal === undefined ? {} : { signal }),
    });
    return shaped(response);
  };
}

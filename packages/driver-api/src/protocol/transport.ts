import { createNdjsonDecoder, encodeNdjson } from './framing';
import { MAX_MESSAGE_BYTES, MAX_PENDING_WRITE_BYTES } from './limits';

// The transports protocol messages travel over (WP 5.1 §3.3.1). Both frame with NDJSON, so a peer's limits apply the
// same way over a child's pipes and in memory. No `node:*` import: the stream transport is duck-typed.

export interface ProtocolTransport {
  /** Sends one message; does nothing once the transport is closed. */
  send(message: unknown): void;
  /** Each decoded message from the peer. Returns a function that removes the listener. */
  onMessage(cb: (value: unknown) => void): () => void;
  /**
   * Protocol violations and failures: framing errors (an oversized line, invalid UTF-8, a line that isn't JSON), a
   * message listener that threw, input errors, and a peer that stopped reading its input.
   */
  onError(cb: (error: Error) => void): () => void;
  /** The peer's side ended. Called once. */
  onClose(cb: (reason: string) => void): () => void;
  /** Ends this side's output. */
  close(): void;
}

/** A readable byte stream, such as a child's stdout or the driver's process.stdin. */
export interface ByteInput {
  on(event: 'data' | 'end' | 'error', cb: (value?: unknown) => void): unknown;
}

/** A writable text stream, such as a child's stdin or the driver's process.stdout. */
export interface TextOutput {
  write(text: string): boolean;
  end(): void;
  /** Bytes written but not yet taken by the peer, where the stream knows it (a Node Writable does). */
  readonly writableLength?: number;
}

function listeners<A extends unknown[]>() {
  const set = new Set<(...args: A) => void>();
  return {
    add: (cb: (...args: A) => void): (() => void) => {
      set.add(cb);
      return () => set.delete(cb);
    },
    emit: (...args: A): void => {
      for (const cb of [...set]) cb(...args);
    },
  };
}

/** The receiving half every transport shares: a decoder that feeds the listeners, and a close reported once. */
function receiver(maxBytes: number) {
  const messages = listeners<[unknown]>();
  const errors = listeners<[Error]>();
  const closes = listeners<[string]>();
  let ended = false;
  const decoder = createNdjsonDecoder(messages.emit, errors.emit, maxBytes);
  return {
    decoder,
    error: errors.emit,
    /** The peer's side ended; `flush` decodes a last line without a newline, which a failed input never does. */
    end(reason: string, flush = true): void {
      if (ended) return;
      ended = true;
      if (flush) decoder.end();
      closes.emit(reason);
    },
    on: {
      onMessage: messages.add,
      onError: errors.add,
      onClose: closes.add,
    },
  };
}

const encoder = new TextEncoder();

/** A transport over a byte input and a text output: a child's stdout and stdin, or the driver's stdin and stdout. */
export function createStreamTransport(
  input: ByteInput,
  output: TextOutput,
  maxBytes: number = MAX_MESSAGE_BYTES,
): ProtocolTransport {
  const inbound = receiver(maxBytes);
  let closed = false;
  let overflowed = false;
  input.on('data', (chunk) => {
    if (chunk instanceof Uint8Array) inbound.decoder.push(chunk);
    else if (typeof chunk === 'string') inbound.decoder.push(encoder.encode(chunk));
  });
  input.on('end', () => inbound.end('end'));
  input.on('error', (error) => {
    inbound.error(error instanceof Error ? error : new Error('The input failed'));
    inbound.end('error', false);
  });
  return {
    ...inbound.on,
    send(message) {
      if (closed) return;
      output.write(encodeNdjson(message));
      if (!overflowed && (output.writableLength ?? 0) > MAX_PENDING_WRITE_BYTES) {
        overflowed = true;
        inbound.error(
          new Error(`The peer stopped reading: over ${MAX_PENDING_WRITE_BYTES} bytes wait in its input`),
        );
      }
    },
    close() {
      if (closed) return;
      closed = true;
      output.end();
    },
  };
}

/**
 * Two connected transports in one process, for tests and in-process drivers. Each message is encoded and decoded as
 * on a pipe, asynchronously, so the peer gets a JSON copy and the framing limits apply.
 */
export function createMemoryTransportPair(
  maxBytes: number = MAX_MESSAGE_BYTES,
): [ProtocolTransport, ProtocolTransport] {
  const side = (own: ReturnType<typeof receiver>, peer: ReturnType<typeof receiver>): ProtocolTransport => {
    let closed = false;
    return {
      ...own.on,
      send(message) {
        if (closed) return;
        const bytes = encoder.encode(encodeNdjson(message));
        queueMicrotask(() => peer.decoder.push(bytes));
      },
      close() {
        if (closed) return;
        closed = true;
        queueMicrotask(() => peer.end('end'));
      },
    };
  };
  const a = receiver(maxBytes);
  const b = receiver(maxBytes);
  return [side(a, b), side(b, a)];
}

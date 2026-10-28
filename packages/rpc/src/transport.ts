import type { RpcMessage } from './protocol';

/**
 * A message channel the RPC client and server run over (spec 02 §4.1). Messages arrive in the order they were sent.
 */
export interface RpcTransport {
  send(message: RpcMessage): void;
  /** Returns a function that removes the listener. */
  onMessage(listener: (message: unknown) => void): () => void;
  /** Called once when the other side goes away, where the channel can tell. */
  onClose?(listener: () => void): () => void;
  close(): void;
}

/**
 * A DOM MessagePort: the renderer's window port. Node's global MessageChannel (worker_threads) has the same surface.
 * Ports that support the `close` event (Chromium, Node) report the other side going away.
 */
export function messagePortTransport(port: MessagePort): RpcTransport {
  return {
    send: (message) => port.postMessage(message),
    onMessage(listener) {
      const handler = (event: MessageEvent): void => listener(event.data);
      port.addEventListener('message', handler);
      port.start();
      return () => port.removeEventListener('message', handler);
    },
    onClose(listener) {
      const handler = (): void => listener();
      port.addEventListener('close', handler);
      return () => port.removeEventListener('close', handler);
    },
    close: () => port.close(),
  };
}

/**
 * The structural surface of Electron's MessagePortMain and of a utility process's `process.parentPort`, so this
 * package needs no `electron` import (spec 02 §4.1). `start` and `close` exist only on MessagePortMain.
 */
export interface ElectronPortLike {
  postMessage(message: unknown): void;
  on(event: 'message', listener: (event: { data: unknown }) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
  off(event: 'message', listener: (event: { data: unknown }) => void): unknown;
  off(event: 'close', listener: () => void): unknown;
  start?(): void;
  close?(): void;
}

/** A window port in the core (MessagePortMain), or the core's parent port. */
export function electronPortTransport(port: ElectronPortLike): RpcTransport {
  return {
    send: (message) => port.postMessage(message),
    onMessage(listener) {
      const handler = (event: { data: unknown }): void => listener(event.data);
      port.on('message', handler);
      port.start?.();
      return () => port.off('message', handler);
    },
    onClose(listener) {
      port.on('close', listener);
      return () => port.off('close', listener);
    },
    close: () => port.close?.(),
  };
}

/**
 * Two connected in-memory transports, for tests and the browser mock mode. Like a real port, delivery is
 * asynchronous and in order, messages wait until the receiving side adds its first listener, and each message is a
 * structured clone, so nothing but cloneable data crosses.
 */
export function createMemoryPair(): [RpcTransport, RpcTransport] {
  interface End {
    listeners: Set<(message: unknown) => void>;
    closeListeners: Set<() => void>;
    inbox: unknown[];
    started: boolean;
    closed: boolean;
  }
  const newEnd = (): End => ({
    listeners: new Set(),
    closeListeners: new Set(),
    inbox: [],
    started: false,
    closed: false,
  });
  const drain = (end: End): void => {
    while (end.started && !end.closed && end.inbox.length > 0) {
      const message = end.inbox.shift();
      for (const listener of [...end.listeners]) listener(message);
    }
  };
  const make = (self: End, other: End): RpcTransport => ({
    send(message) {
      if (self.closed || other.closed) return;
      const copy: unknown = structuredClone(message);
      queueMicrotask(() => {
        other.inbox.push(copy);
        drain(other);
      });
    },
    onMessage(listener) {
      self.listeners.add(listener);
      if (!self.started) {
        self.started = true;
        queueMicrotask(() => drain(self));
      }
      return () => self.listeners.delete(listener);
    },
    onClose(listener) {
      self.closeListeners.add(listener);
      return () => self.closeListeners.delete(listener);
    },
    close() {
      if (self.closed) return;
      self.closed = true;
      self.inbox.length = 0;
      queueMicrotask(() => {
        for (const listener of [...other.closeListeners]) listener();
      });
    },
  });
  const ends: [End, End] = [newEnd(), newEnd()];
  return [make(ends[0], ends[1]), make(ends[1], ends[0])];
}

/**
 * The structural surface of a Node `net.Socket`, or any byte stream like it, so this package imports no Node module.
 * `error` is always followed by `close`.
 */
export interface ByteStreamLike {
  write(chunk: string): unknown;
  on(event: 'data', listener: (chunk: Uint8Array | string) => void): unknown;
  on(event: 'close' | 'error', listener: () => void): unknown;
  off(event: 'data', listener: (chunk: Uint8Array | string) => void): unknown;
  off(event: 'close' | 'error', listener: () => void): unknown;
  destroy(): void;
}

const NEWLINE = 0x0a;

function joined(parts: Uint8Array[], length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  return bytes;
}

/**
 * One JSON message per line (NDJSON) over a byte stream: the MCP bridge's local socket or named pipe (WP 5.18). A line
 * received longer than `maxInboundBytes`, one to send longer than `maxOutboundBytes`, a line that isn't UTF-8 JSON, or
 * an empty line closes the stream: the other side isn't a peer this protocol knows. Each direction has its own cap, so
 * a server can take short requests and still send long replies (review of #421). A long line is refused before its
 * newline arrives, so a peer can't make the reader hold more than `maxInboundBytes`. Messages wait until the first
 * listener, as a port's do.
 */
export function streamTransport(
  stream: ByteStreamLike,
  options: { maxInboundBytes: number; maxOutboundBytes: number },
): RpcTransport {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const listeners = new Set<(message: unknown) => void>();
  const closeListeners = new Set<() => void>();
  const inbox: unknown[] = [];
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;
  let closed = false;

  const drain = (): void => {
    while (!closed && listeners.size > 0 && inbox.length > 0) {
      const message = inbox.shift();
      for (const listener of [...listeners]) listener(message);
    }
  };

  function close(): void {
    if (closed) return;
    closed = true;
    stream.off('data', onData);
    stream.off('close', close);
    pending = [];
    inbox.length = 0;
    stream.destroy();
    for (const listener of [...closeListeners]) listener();
  }

  /** Parses the line held so far; false when it closed the stream. */
  function endLine(): boolean {
    const bytes = joined(pending, pendingBytes);
    pending = [];
    pendingBytes = 0;
    let message: unknown;
    try {
      message = JSON.parse(decoder.decode(bytes));
    } catch {
      close();
      return false;
    }
    inbox.push(message);
    drain();
    return !closed;
  }

  function onData(chunk: Uint8Array | string): void {
    let bytes = typeof chunk === 'string' ? encoder.encode(chunk) : chunk;
    while (!closed) {
      const at = bytes.indexOf(NEWLINE);
      const part = at === -1 ? bytes : bytes.subarray(0, at);
      if (pendingBytes + part.length > options.maxInboundBytes) return close();
      if (part.length > 0) {
        pending.push(part.slice());
        pendingBytes += part.length;
      }
      if (at === -1 || !endLine()) return;
      bytes = bytes.subarray(at + 1);
    }
  }

  stream.on('data', onData);
  stream.on('close', close);
  // `close` follows `error`; without a listener Node would throw it.
  stream.on('error', () => undefined);

  return {
    send(message) {
      if (closed) return;
      const line = JSON.stringify(message);
      if (encoder.encode(line).length > options.maxOutboundBytes) return close();
      stream.write(`${line}\n`);
    },
    onMessage(listener) {
      listeners.add(listener);
      queueMicrotask(drain);
      return () => listeners.delete(listener);
    },
    onClose(listener) {
      closeListeners.add(listener);
      return () => closeListeners.delete(listener);
    },
    close,
  };
}

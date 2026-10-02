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

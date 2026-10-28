import { EventEmitter } from 'node:events';

import type { ByteStreamLike } from '@suite/rpc';

/** One end of an in-memory byte stream: what one end writes, the other receives as `data`, in order. */
class End extends EventEmitter implements ByteStreamLike {
  peer!: End;
  private closing = false;
  private closed = false;

  constructor(private readonly log: (chunk: string) => void) {
    super();
  }

  write(chunk: string): boolean {
    if (this.closing) return false;
    this.log(chunk);
    const peer = this.peer;
    queueMicrotask(() => {
      if (!peer.closed) peer.emit('data', chunk);
    });
    return true;
  }

  /** Data written before `destroy` still arrives, as a socket flushes it; then both ends close. */
  destroy(): void {
    if (this.closing) return;
    this.closing = true;
    queueMicrotask(() => {
      this.closed = true;
      this.emit('close');
      this.peer.destroy();
    });
  }
}

/** A connected pair of byte streams; `frames` records every chunk either end wrote. */
export function byteStreamPair(frames: string[] = []): {
  client: ByteStreamLike;
  server: ByteStreamLike;
  frames: string[];
} {
  const log = (chunk: string): void => {
    frames.push(chunk);
  };
  const client = new End(log);
  const server = new End(log);
  client.peer = server;
  server.peer = client;
  return { client, server, frames };
}

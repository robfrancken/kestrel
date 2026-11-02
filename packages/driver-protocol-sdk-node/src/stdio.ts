import { createStreamTransport, type ByteInput, type TextOutput } from '@suite/driver-api/protocol';

import type { ServedEngine } from './context';
import { serveDriver, type ServeOptions } from './server';

// A driver process's entry point (WP 5.1 §3.9, docs/protocols/external-driver.md §2.1): the server over the
// process's stdin and stdout. stdout carries protocol messages and nothing else, so the console's stdout methods go
// to stderr, the driver's log. The process exits once the server has stopped: after `exit`, or when stdin ends
// (the host closed it, or died), well within the 2 s the protocol allows.

/** The streams and the exit `serveStdio` uses; tests pass their own. */
export interface StdioStreams {
  stdin: ByteInput;
  stdout: TextOutput & { on(event: 'error', cb: () => void): unknown };
  exit(code: number): void;
}

/** `serveStdio` over the streams given. */
export function serveStreams(
  engines: ServedEngine[],
  opts: ServeOptions,
  io: StdioStreams,
): { closed: Promise<void> } {
  // A host that stopped reading (EPIPE) is gone: there is no one left to answer.
  io.stdout.on('error', () => io.exit(0));
  const served = serveDriver(engines, createStreamTransport(io.stdin, io.stdout), opts);
  void served.closed.then(() => io.exit(0));
  return served;
}

/**
 * Serves `engines` over process.stdin and process.stdout, and exits (code 0) when stdin ends or after the host's
 * `exit`. Nothing else may write to stdout: console.log, info and debug write to stderr from here on.
 */
export function serveStdio(engines: ServedEngine[], opts: ServeOptions): void {
  /* eslint-disable no-console -- stdout carries protocol messages only: the console's stdout methods go to stderr. */
  console.log = console.error;
  console.info = console.error;
  console.debug = console.error;
  /* eslint-enable no-console */
  serveStreams(engines, opts, {
    stdin: process.stdin,
    stdout: process.stdout,
    exit: (code) => process.exit(code),
  });
}

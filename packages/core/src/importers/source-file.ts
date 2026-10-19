import { constants } from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

import { suiteError } from '@suite/contracts';

// Every read of another app's file goes through here (ROB-129). Such a read can block in open(2) for good: macOS
// holds it while it waits for the user to allow access to another app's data (a prompt a utility process can't
// show), and a hung network mount does the same. The core's async fs calls share libuv's four threadpool threads,
// so four stuck reads used to stall every file operation in the core. Here each read runs in a worker thread of its
// own with synchronous fs, which blocks only that thread (a worker's async fs would still use the shared threadpool),
// and the core stops waiting at a deadline.

/** A source's settings file is a few kilobytes; anything this large isn't one. */
export const SETTINGS_FILE_MAX_BYTES = 16 * 1024 * 1024;

/** How long a read may take before the source is reported as not answering. */
export const SOURCE_READ_DEADLINE_MS = 5000;

/**
 * Opened read-only and without blocking (a FIFO would wait for a writer). Links are followed: an app's data folder
 * may be a link the user made. Windows has no O_NONBLOCK.
 */
const SOURCE_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);

export interface ReadRequest {
  file: string;
  /** open(2)'s flags: SOURCE_FLAGS for every source. */
  flags: number;
  maxBytes: number;
  /** A new file to stream the contents into instead of sending them back, or null. */
  copyTo: string | null;
}

type Reply =
  | { bytes: Uint8Array | null }
  | { refused: 'notAFile' | 'tooLarge' }
  | { failed: { code: string | undefined; message: string } };

/**
 * The reader thread's code: plain CommonJS, so it needs no bundle of its own, and only synchronous fs. It checks the
 * open handle, so a folder, device or FIFO is refused unread, and it stops at `maxBytes` even if the file grows.
 */
const READER = `
const { closeSync, fstatSync, openSync, readSync, writeSync } = require('node:fs');
const { parentPort, workerData } = require('node:worker_threads');
const { file, flags, maxBytes, copyTo } = workerData;

function read() {
  const fd = openSync(file, flags);
  try {
    const info = fstatSync(fd);
    if (!info.isFile()) return { refused: 'notAFile' };
    if (info.size > maxBytes) return { refused: 'tooLarge' };
    const out = copyTo === null ? null : openSync(copyTo, 'wx', 0o600);
    try {
      const chunk = Buffer.alloc(1024 * 1024);
      const parts = [];
      let total = 0;
      for (let n; (n = readSync(fd, chunk, 0, chunk.length, null)) > 0; ) {
        total += n;
        if (total > maxBytes) return { refused: 'tooLarge' };
        if (out === null) parts.push(Buffer.from(chunk.subarray(0, n)));
        else for (let done = 0; done < n; ) done += writeSync(out, chunk, done, n - done);
      }
      return { bytes: out === null ? Buffer.concat(parts, total) : null };
    } finally {
      if (out !== null) closeSync(out);
    }
  } finally {
    closeSync(fd);
  }
}

let reply;
try {
  reply = read();
} catch (error) {
  reply = { failed: { code: error.code, message: error.message } };
}
parentPort.postMessage(reply);
`;

/** Files whose reader thread is still stuck past its deadline: not read again until that thread has ended. */
const stuck = new Set<string>();

// A failure that leaves the file found but unreadable names it by its base name: detection reports the message as
// the source's reason, beside its path.

const notAnswering = (file: string) =>
  suiteError(
    'TIMEOUT',
    `${path.basename(file)} didn't answer within ${SOURCE_READ_DEADLINE_MS / 1000} seconds`,
    {
      retryable: true,
    },
  );

const readError = (file: string, detail: string) =>
  suiteError('IO_ERROR', `Could not read ${path.basename(file)}`, { detail });

/** The error a reader's reply stands for, when it didn't read the file. */
function replyError(file: string, maxBytes: number, reply: Exclude<Reply, { bytes: unknown }>): Error {
  if ('refused' in reply)
    return reply.refused === 'notAFile'
      ? suiteError('NOT_FOUND', `${file} is not a file`)
      : suiteError('INVALID_INPUT', `${path.basename(file)} is over ${maxBytes / 1024 / 1024} MB`);
  if (reply.failed.code === 'ENOENT') return suiteError('NOT_FOUND', `No file at ${file}`);
  return readError(file, reply.failed.message);
}

/**
 * Runs one read in a reader thread. At the deadline it rejects TIMEOUT and terminates the thread, which ends once its
 * call returns, if ever; it no longer keeps the core running. NOT_FOUND for a missing file or one that isn't a regular
 * file, INVALID_INPUT for one over `maxBytes`, IO_ERROR otherwise.
 */
export function readInWorker(
  request: ReadRequest,
  deadlineMs = SOURCE_READ_DEADLINE_MS,
): Promise<Uint8Array | null> {
  const { file, maxBytes } = request;
  if (stuck.has(file)) return Promise.reject(notAnswering(file));
  return new Promise((resolve, reject) => {
    const worker = new Worker(READER, { eval: true, workerData: request });
    let settled = false;
    const settle = (outcome: Uint8Array | null | Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (outcome instanceof Error) reject(outcome);
      else resolve(outcome);
    };
    const timer = setTimeout(() => {
      stuck.add(file);
      worker.once('exit', () => stuck.delete(file));
      worker.unref();
      void worker.terminate();
      settle(notAnswering(file));
    }, deadlineMs);
    worker.once('message', (reply: Reply) =>
      settle('bytes' in reply ? reply.bytes : replyError(file, maxBytes, reply)),
    );
    worker.once('error', (error: Error) => settle(readError(file, error.message)));
    worker.once('exit', () => settle(readError(file, 'The reader stopped')));
  });
}

/** A source file's contents (see readInWorker for how a read fails). */
export async function readSourceFile(file: string, maxBytes = SETTINGS_FILE_MAX_BYTES): Promise<Buffer> {
  const bytes = await readInWorker({ file, flags: SOURCE_FLAGS, maxBytes, copyTo: null });
  if (bytes === null) throw suiteError('INTERNAL', `The reader sent nothing back for ${file}`);
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** Copies a source file into `to`, a file that must not exist yet (see readInWorker for how a read fails). */
export async function copySourceFile(file: string, to: string, maxBytes: number): Promise<void> {
  await readInWorker({ file, flags: SOURCE_FLAGS, maxBytes, copyTo: to });
}

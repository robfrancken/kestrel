import { suiteError } from '@suite/contracts';
import type { ClientChannel } from 'ssh2';

import { MAX_HOPS } from './config/resolve';
import { Redactor, redactingOptions } from './redact';
import { connectChain, type Chain } from './tunnel/chain';
import type { SshExecResult, SshProcess, SshSession, SshSessionOptions } from './types';

// Exec sessions (suite integration design §4.2): the same hop, host-key and secret callbacks as a tunnel, running
// commands on the last hop instead of forwarding a port.

const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;
const TRUNCATED = '\n[output truncated]';

const cancelled = () => suiteError('CANCELLED', 'The SSH command was cancelled');
const sessionClosed = () => suiteError('CONNECTION_LOST', 'The SSH session is closed');

/**
 * Wraps an open channel: stdin / stdout are the channel itself, the exit arrives with 'close', which ssh2 emits only
 * after stdout has ended (as a child process's 'close' waits for its output to be read).
 */
function channelProcess(channel: ClientChannel, signal: AbortSignal | undefined): SshProcess {
  let finished = false;
  let killed = false;
  let code: number | null = null;
  let exitSignal: string | null = null;
  const kill = () => {
    if (finished || killed) return;
    killed = true;
    channel.signal('KILL');
    channel.close();
    // ssh2 emits 'close' only once stdout has ended; drop unread output so `exited` settles.
    channel.resume();
    channel.stderr.resume();
  };
  const onAbort = () => kill();
  signal?.addEventListener('abort', onAbort, { once: true });
  channel.on('exit', (exitCode: number | null, signalName?: string) => {
    code = typeof exitCode === 'number' ? exitCode : null;
    exitSignal = typeof signalName === 'string' ? signalName : null;
  });
  const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
    channel.once('close', () => {
      finished = true;
      signal?.removeEventListener('abort', onAbort);
      resolve({ code, signal: exitSignal });
    });
  });
  return { stdin: channel, stdout: channel, stderr: channel.stderr, exited, kill };
}

/** Collects a stream's chunks up to `limit` bytes. */
class Capped {
  private readonly chunks: Buffer[] = [];
  private size = 0;
  truncated = false;

  constructor(private readonly limit: number) {}

  push(chunk: Buffer): void {
    const room = this.limit - this.size;
    if (chunk.length > room) this.truncated = true;
    if (room <= 0) return;
    const kept = chunk.length > room ? chunk.subarray(0, room) : chunk;
    this.chunks.push(kept);
    this.size += kept.length;
  }

  text(): string {
    return Buffer.concat(this.chunks).toString('utf8');
  }
}

class Session implements SshSession {
  private closed = false;

  constructor(
    private readonly chain: Chain,
    private readonly redactor: Redactor,
  ) {
    chain.onDrop(() => {
      this.closed = true;
    });
  }

  exec(
    command: string,
    options: { signal?: AbortSignal; maxOutputBytes?: number } = {},
  ): Promise<SshExecResult> {
    const { signal } = options;
    const limit = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    if (signal?.aborted) return Promise.reject(cancelled());
    if (this.closed) return Promise.reject(sessionClosed());
    return new Promise((resolve, reject) => {
      let channel: ClientChannel | null = null;
      let settled = false;
      const finish = (error: Error | null, result?: SshExecResult) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        if (error === null && result !== undefined) resolve(result);
        else reject(error ?? cancelled());
      };
      const onAbort = () => {
        finish(cancelled());
        if (channel !== null) {
          channel.signal('KILL');
          channel.close();
        }
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      const failed = (error: unknown) => finish(this.openFailed(error));
      try {
        this.chain.last.exec(command, (error, opened) => {
          if (error !== undefined && error !== null) return failed(error);
          if (settled) {
            opened.close();
            return;
          }
          channel = opened;
          const stdout = new Capped(limit);
          const stderr = new Capped(limit);
          let code: number | null = null;
          opened.on('data', (chunk: Buffer) => stdout.push(chunk));
          opened.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
          opened.on('exit', (exitCode: number | null) => {
            code = typeof exitCode === 'number' ? exitCode : null;
          });
          opened.once('close', () => {
            const truncated = stdout.truncated || stderr.truncated;
            finish(null, {
              stdout: stdout.text(),
              stderr: stderr.text() + (truncated ? TRUNCATED : ''),
              code,
              truncated: stdout.truncated,
            });
          });
        });
      } catch (error) {
        // ssh2 throws synchronously when the client is no longer connected.
        failed(error);
      }
    });
  }

  spawn(command: string, options: { signal?: AbortSignal } = {}): Promise<SshProcess> {
    const { signal } = options;
    if (signal?.aborted) return Promise.reject(cancelled());
    if (this.closed) return Promise.reject(sessionClosed());
    return new Promise((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        settled = true;
        reject(cancelled());
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      const settle = (error: Error | null, channel?: ClientChannel) => {
        signal?.removeEventListener('abort', onAbort);
        if (settled) {
          // Aborted while the channel was opening.
          channel?.close();
          return;
        }
        settled = true;
        if (error !== null || channel === undefined) reject(error ?? cancelled());
        else resolve(channelProcess(channel, signal));
      };
      try {
        this.chain.last.exec(command, (error, opened) => {
          if (error !== undefined && error !== null) settle(this.openFailed(error));
          else settle(null, opened);
        });
      } catch (error) {
        // ssh2 throws synchronously when the client is no longer connected.
        settle(this.openFailed(error));
      }
    });
  }

  /** An error safe to show: the ssh2 message with every known secret redacted. */
  private openFailed(error: unknown): Error {
    return suiteError(
      'SSH_CONNECT_FAILED',
      `Could not run a command over SSH: ${this.redactor.redact(error instanceof Error ? error.message : String(error))}`,
      { retryable: true },
    );
  }

  close(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      this.chain.end();
    }
    return Promise.resolve();
  }
}

export async function openSshSession(options: SshSessionOptions): Promise<SshSession> {
  if (!Array.isArray(options.hops) || options.hops.length === 0 || options.hops.length > MAX_HOPS) {
    throw suiteError('SSH_CONFIG_ERROR', `An SSH connection needs 1–${MAX_HOPS} hops`);
  }
  if (options.signal?.aborted) throw suiteError('CANCELLED', 'The SSH connection was cancelled');
  const redactor = new Redactor();
  const emit = (event: Parameters<NonNullable<SshSessionOptions['onEvent']>>[0]) => {
    try {
      options.onEvent?.(event);
    } catch {
      // A listener's failure must not break the session.
    }
  };
  const chain = await connectChain({
    options: redactingOptions(options, redactor),
    emit,
    debug: (message) => emit({ type: 'debug', message: redactor.redact(message) }),
    redact: (text) => redactor.redact(text),
    signal: options.signal ?? new AbortController().signal,
  });
  return new Session(chain, redactor);
}

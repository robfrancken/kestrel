import { suiteError } from '@suite/contracts';
import type { ClientChannel } from 'ssh2';

import { MAX_HOPS } from './config/resolve';
import { Redactor, redactingOptions } from './redact';
import { connectChain, type Chain } from './tunnel/chain';
import type { SshExecResult, SshSession, SshSessionOptions } from './types';

// Exec sessions (suite integration design §4.2): the same hop, host-key and secret callbacks as a tunnel, running
// commands on the last hop instead of forwarding a port.

const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;
const TRUNCATED = '\n[output truncated]';

const cancelled = () => suiteError('CANCELLED', 'The SSH command was cancelled');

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
    if (this.closed) return Promise.reject(suiteError('CONNECTION_LOST', 'The SSH session is closed'));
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
      const failed = (error: unknown) =>
        finish(
          suiteError(
            'SSH_CONNECT_FAILED',
            `Could not run a command over SSH: ${this.redactor.redact(error instanceof Error ? error.message : String(error))}`,
            { retryable: true },
          ),
        );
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
            });
          });
        });
      } catch (error) {
        // ssh2 throws synchronously when the client is no longer connected.
        failed(error);
      }
    });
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

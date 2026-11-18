import type { Duplex, Readable, Writable } from 'node:stream';

import type { SuiteError, SshAuthMethod } from '@suite/contracts';

// Spec 02 §6.5: the @suite/ssh API. WP 1.5 implements it; WP 1.6 codes against it.

export interface ResolvedSshHop {
  host: string;
  port: number;
  user: string;
  auth: SshAuthMethod;
  /** Explicit keyFile, then IdentityFile entries, then default keys (auth 'auto'). */
  keyFiles: string[];
  /** SSH_AUTH_SOCK path, 'pageant', or the Windows OpenSSH agent pipe. */
  agent: string | null;
  /**
   * Agent and key files only, whatever `auth` says: no keyboard-interactive and no password are ever tried. A login
   * proving that a user gets in by key (deploy Phase 3's sshd guard) sets it.
   */
  keysOnly?: boolean;
}

export type SshEvent =
  | { type: 'hopConnecting'; hop: number }
  | { type: 'hopConnected'; hop: number; durationMs: number }
  | { type: 'ready'; localPort: number }
  | { type: 'dropped'; error: SuiteError }
  | { type: 'reconnecting'; attempt: number; delayMs: number }
  | { type: 'reconnected' }
  | { type: 'closed' }
  /** Redacted. */
  | { type: 'debug'; message: string };

export interface SshTunnelOptions {
  /** 1–5 hops. */
  hops: ResolvedSshHop[];
  target: { host: string; port: number };
  keepaliveIntervalMs: number;
  keepaliveCountMax: number;
  readyTimeoutMs: number;
  verifyHostKey(
    hop: number,
    key: { host: string; port: number; keyType: string; fingerprintSha256: string; keyBase64: string },
  ): Promise<'accept' | 'reject'>;
  /** null = cancel. */
  keyboardInteractive(
    hop: number,
    request: { name: string; instructions: string; prompts: { prompt: string; echo: boolean }[] },
  ): Promise<string[] | null>;
  /** Requested lazily, only when needed. */
  getSecret(hop: number, kind: 'password' | 'passphrase'): Promise<string | null>;
  /**
   * Hop 1's TCP socket, made by the caller's egress gate (suite principles §3.2); resolves once connected. Later hops
   * ride forwardOut channels, so nothing else in the chain opens a socket. It's called again on every reconnect, and
   * `signal` aborts it when the chain is cancelled or `readyTimeoutMs` passes.
   */
  openSocket(target: { host: string; port: number }, signal: AbortSignal): Promise<Duplex>;
  onEvent?(event: SshEvent): void;
  signal?: AbortSignal;
}

export interface SshTunnel {
  readonly localHost: '127.0.0.1';
  readonly localPort: number;
  state(): 'ready' | 'reconnecting' | 'closed';
  close(): Promise<void>;
}

export interface OpenSshKnownHost {
  hosts: string[];
  hashed: boolean;
  keyType: string;
  keyBase64: string;
  marker: '@revoked' | '@cert-authority' | null;
}

/** An exec session (suite integration design §4.2): the tunnel's hop chain, ending at the last hop itself. */
export type SshSessionOptions = Omit<SshTunnelOptions, 'target'>;

export interface SshExecResult {
  stdout: string;
  stderr: string;
  /** null when the command was killed by a signal or the channel closed without an exit status. */
  code: number | null;
  /**
   * stdout reached `maxOutputBytes` and the rest was dropped, so its last line may be cut short. Every session sets it;
   * a result made without it (a test's fake) reads as not cut.
   */
  truncated?: boolean;
}

/** A command running on the last hop, with its streams as they arrive. */
export interface SshProcess {
  stdin: Writable;
  stdout: Readable;
  stderr: Readable;
  /**
   * Resolves when the channel closes, which happens only once stdout has been read to its end (or the process was
   * killed). `code` is null when killed or closed without an exit status.
   */
  exited: Promise<{ code: number | null; signal: string | null }>;
  /** Sends KILL and closes the channel; does nothing once the command has finished or was already killed. */
  kill(): void;
}

export interface SshSession {
  /**
   * Runs one command on the last hop. Output past `maxOutputBytes` (default 1 MiB) per stream is cut: `truncated` says
   * stdout was, and stderr ends with a note when either was.
   */
  exec(command: string, options?: { signal?: AbortSignal; maxOutputBytes?: number }): Promise<SshExecResult>;
  /** Starts one command on the last hop and streams its stdin and output. Aborting `signal` kills it. */
  spawn(command: string, options?: { signal?: AbortSignal }): Promise<SshProcess>;
  close(): Promise<void>;
}

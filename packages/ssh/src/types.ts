import type { FtError, SshAuthMethod } from '@freetable/contracts';

// Spec 02 §6.5: the @freetable/ssh API. WP 1.5 implements it; WP 1.6 codes against it.

export interface ResolvedSshHop {
  host: string;
  port: number;
  user: string;
  auth: SshAuthMethod;
  /** Explicit keyFile, then IdentityFile entries, then default keys (auth 'auto'). */
  keyFiles: string[];
  /** SSH_AUTH_SOCK path, 'pageant', or the Windows OpenSSH agent pipe. */
  agent: string | null;
}

export type SshEvent =
  | { type: 'hopConnecting'; hop: number }
  | { type: 'hopConnected'; hop: number; durationMs: number }
  | { type: 'ready'; localPort: number }
  | { type: 'dropped'; error: FtError }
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

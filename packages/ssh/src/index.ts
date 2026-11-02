import os from 'node:os';
import path from 'node:path';

import type { SshConfigHost, SshHop } from '@suite/contracts';

import { listConfigHostsWith, resolveHopsWith } from './config/resolve';
import { currentSystem } from './config/system';
import { fingerprintSha256 as fingerprint } from './known-hosts/fingerprint';
import { matchKnownHost as match } from './known-hosts/match';
import { readKnownHostsFile } from './known-hosts/parse';
import { openSshSession as openSession } from './session';
import { openTunnel as open } from './tunnel/tunnel';
import type {
  OpenSshKnownHost,
  ResolvedSshHop,
  SshSession,
  SshSessionOptions,
  SshTunnel,
  SshTunnelOptions,
} from './types';

// @suite/ssh: SSH tunnels, ssh-config resolution and known-hosts checks (spec 02 §6.5). WP 0.2 froze the API; WP 1.5
// implements it in config/, known-hosts/, auth/ and tunnel/. The signatures are spelled out as types and frozen.

export type {
  OpenSshKnownHost,
  ResolvedSshHop,
  SshEvent,
  SshExecResult,
  SshProcess,
  SshSession,
  SshSessionOptions,
  SshTunnel,
  SshTunnelOptions,
} from './types';

/**
 * The reconnect backoff (spec 01 §4.8: 1 s up to 30 s, 20 % jitter), shared with the core's cloud tunnel supervisor
 * (WP 5.19 plan §3.4).
 */
export { backoffDelay, retryWithBackoff, type RetryOptions } from './tunnel/reconnect';

/** Opens a chain of 1–5 hops and a local forward on 127.0.0.1 shared by every socket (spec 01 §4.8). */
export const openTunnel: (options: SshTunnelOptions) => Promise<SshTunnel> = open;

/** Connects 1–5 hops and runs commands on the last one (suite integration design §4.2). */
export const openSshSession: (options: SshSessionOptions) => Promise<SshSession> = openSession;

/** Applies ~/.ssh/config (with Include), expands ProxyJump chains, fills defaults (OS user, port 22, default keys, agent). */
export const resolveHops: (hops: SshHop[], options?: { configPath?: string }) => Promise<ResolvedSshHop[]> = (
  hops,
  options = {},
) => resolveHopsWith(hops, { ...options, system: currentSystem() });

/** Every concrete (non-wildcard) Host alias with its resolved fields, for autocomplete. */
export const listConfigHosts: (options?: { configPath?: string }) => Promise<SshConfigHost[]> = (
  options = {},
) => listConfigHostsWith({ ...options, system: currentSystem() });

/** Entries of `~/.ssh/known_hosts` (or `path`), including hashed ones; read-only. */
export const readOpenSshKnownHosts: (options?: { path?: string }) => Promise<OpenSshKnownHost[]> = (
  options = {},
) => readKnownHostsFile(options.path ?? path.join(os.homedir(), '.ssh', 'known_hosts'));

export const matchKnownHost: (
  entries: OpenSshKnownHost[],
  host: string,
  port: number,
  keyType: string,
  keyBase64: string,
) => 'match' | 'mismatch' | 'revoked' | 'unknown' = match;

/** 'SHA256:…', as OpenSSH prints it. */
export const fingerprintSha256: (keyBase64: string) => string = fingerprint;

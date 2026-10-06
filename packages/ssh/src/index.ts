import os from 'node:os';
import path from 'node:path';

import { ftError, type SshConfigHost, type SshHop } from '@suite/contracts';

import { listConfigHostsWith, resolveHopsWith } from './config/resolve';
import { currentSystem } from './config/system';
import { fingerprintSha256 as fingerprint } from './known-hosts/fingerprint';
import { matchKnownHost as match } from './known-hosts/match';
import { readKnownHostsFile } from './known-hosts/parse';
import type { OpenSshKnownHost, ResolvedSshHop, SshTunnel, SshTunnelOptions } from './types';

// @suite/ssh: SSH tunnels, ssh-config resolution and known-hosts checks (spec 02 §6.5). WP 0.2 ships the API
// with stubs: the two readers return nothing, everything else fails with UNSUPPORTED until WP 1.5. The signatures
// are spelled out as types so WP 1.5 replaces bodies, not shapes.

export type { OpenSshKnownHost, ResolvedSshHop, SshEvent, SshTunnel, SshTunnelOptions } from './types';

const notYet = (what: string) => ftError('UNSUPPORTED', `${what} is not implemented yet (WP 1.5)`);

export const openTunnel: (options: SshTunnelOptions) => Promise<SshTunnel> = () =>
  Promise.reject(notYet('SSH tunnels'));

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

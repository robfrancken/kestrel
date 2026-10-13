import path from 'node:path';

import { suiteError, type SshConfigHost, type SshHop } from '@suite/contracts';

import type { ResolvedSshHop } from '../types';
import { detectAgent } from './agent';
import { loadConfig, matchPatternList, type ConfigBlock } from './parse';
import type { SshSystem } from './system';
import { expandPath, expandTokens } from './tokens';

/** Spec 02 §2.1: an SSH chain has 1–5 hops. */
export const MAX_HOPS = 5;
const DEFAULT_KEYS = ['id_ed25519', 'id_ecdsa', 'id_rsa'];

export interface ResolveOptions {
  configPath?: string;
  system: SshSystem;
}

interface Computed {
  /** First value obtained for each directive (lower-case name). */
  values: Map<string, string>;
  identityFiles: string[];
}

const configError = (message: string) => suiteError('SSH_CONFIG_ERROR', message);

/**
 * Evaluates the config for one host the way ssh(1) does: blocks in order, the first value obtained for each option
 * wins, IdentityFile accumulates. `strict` makes `Match exec` an error when the rest of its criteria match; when
 * false (listing aliases) such blocks are skipped. Nothing is ever executed.
 */
function compute(
  blocks: ConfigBlock[],
  originalHost: string,
  explicitUser: string | null,
  system: SshSystem,
  strict: boolean,
): Computed {
  const values = new Map<string, string>();
  const identityFiles: string[] = [];
  if (explicitUser !== null) values.set('user', explicitUser);

  const criterionHolds = (name: string, value: string): boolean => {
    const list = value.split(',');
    switch (name) {
      case 'all':
        return true;
      case 'host':
        return matchPatternList(list, values.get('hostname') ?? originalHost, true);
      case 'originalhost':
        return matchPatternList(list, originalHost, true);
      case 'user':
        return matchPatternList(list, values.get('user') ?? system.localUser, false);
      case 'localuser':
        return matchPatternList(list, system.localUser, false);
      default:
        // canonical, final, tagged, address, localnetwork…: never true here, as if ssh never reached that pass.
        return false;
    }
  };

  for (const block of blocks) {
    const applies = block.conditions.every((condition) => {
      if (condition.kind === 'host') return matchPatternList(condition.patterns, originalHost, true);
      const exec = condition.criteria.find(({ name }) => name === 'exec');
      const others = condition.criteria.filter(({ name }) => name !== 'exec');
      if (!others.every(({ name, value }) => criterionHolds(name, value))) return false;
      if (exec === undefined) return true;
      if (strict) {
        throw configError(
          `ssh config "Match exec" is not supported, and it may apply to ${originalHost}. Set the hop's fields explicitly instead.`,
        );
      }
      return false;
    });
    if (!applies) continue;
    for (const directive of block.directives) {
      const value = directive.values.join(' ');
      if (directive.name === 'identityfile') identityFiles.push(value);
      else if (!values.has(directive.name)) values.set(directive.name, value);
    }
  }
  return { values, identityFiles };
}

function parsePort(text: string, where: string): number {
  const port = Number(text);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw configError(`Invalid SSH port "${text}" for ${where}`);
  }
  return port;
}

function configFile(options: ResolveOptions): string {
  return options.configPath ?? path.join(options.system.homeDir, '.ssh', 'config');
}

/** One ProxyJump entry: `[user@]host[:port]` or `ssh://[user@]host[:port]`, IPv6 hosts in brackets. */
function parseJump(entry: string): SshHop {
  const spec = entry.replace(/^ssh:\/\//i, '').replace(/\/$/, '');
  const at = spec.lastIndexOf('@');
  const user = at >= 0 ? spec.slice(0, at) : null;
  const hostPort = at >= 0 ? spec.slice(at + 1) : spec;
  const match = /^\[([^\]]+)\](?::(\d+))?$/.exec(hostPort) ?? /^([^:]+)(?::(\d+))?$/.exec(hostPort);
  if (match === null || match[1] === undefined || user === '') {
    throw configError(`Invalid ProxyJump entry "${entry}"`);
  }
  return {
    alias: match[1],
    host: null,
    port: match[2] === undefined ? null : parsePort(match[2], `ProxyJump ${entry}`),
    user,
    auth: 'auto',
    keyFile: null,
  };
}

class Resolver {
  constructor(
    private readonly blocks: ConfigBlock[],
    private readonly system: SshSystem,
  ) {}

  /** The hop itself, preceded (when `withJumps`) by the hops its ProxyJump chain needs. */
  expand(hop: SshHop, stack: string[], withJumps: boolean): ResolvedSshHop[] {
    const name = hop.alias ?? hop.host;
    if (name === null || name.trim() === '')
      throw configError('An SSH hop needs a host or an ssh config alias');
    if (stack.includes(name)) throw configError(`ProxyJump loop: ${[...stack, name].join(' → ')}`);
    if (stack.length >= MAX_HOPS) throw configError(`The ProxyJump chain is longer than ${MAX_HOPS} hops`);

    const computed = compute(this.blocks, name, hop.user, this.system, true);
    const proxyCommand = computed.values.get('proxycommand');
    if (proxyCommand !== undefined && proxyCommand.toLowerCase() !== 'none') {
      throw configError(
        `ssh config "ProxyCommand" is not supported (used by ${name}). Use ProxyJump or explicit hops instead.`,
      );
    }
    const resolved = this.build(hop, name, computed);
    const proxyJump = computed.values.get('proxyjump');
    if (!withJumps || proxyJump === undefined || proxyJump.toLowerCase() === 'none') return [resolved];

    const chain: ResolvedSshHop[] = [];
    for (const entry of proxyJump.split(',').filter((part) => part.trim() !== '')) {
      chain.push(...this.expand(parseJump(entry.trim()), [...stack, name], true));
      if (chain.length + 1 > MAX_HOPS)
        throw configError(`The ProxyJump chain is longer than ${MAX_HOPS} hops`);
    }
    return [...chain, resolved];
  }

  private build(hop: SshHop, name: string, computed: Computed): ResolvedSshHop {
    const { homeDir, localUser } = this.system;
    const configHostName = computed.values.get('hostname');
    const host =
      hop.host ??
      (configHostName === undefined
        ? name
        : expandTokens(configHostName, { homeDir, localUser, host: name }));
    const configPort = computed.values.get('port');
    const port = hop.port ?? (configPort === undefined ? 22 : parsePort(configPort, name));
    const user = hop.user ?? computed.values.get('user') ?? localUser;
    const tokens = { homeDir, localUser, host, user, port, alias: name };

    const keyFiles: string[] = [];
    const add = (file: string) => {
      if (!keyFiles.includes(file)) keyFiles.push(file);
    };
    if (hop.keyFile !== null) add(expandPath(hop.keyFile, tokens));
    for (const file of computed.identityFiles) add(expandPath(file, tokens));
    if (hop.auth === 'auto' || (hop.auth === 'key' && keyFiles.length === 0)) {
      for (const file of DEFAULT_KEYS) add(path.join(homeDir, '.ssh', file));
    }

    const identityAgent = computed.values.get('identityagent');
    let agent: string | null;
    if (identityAgent === undefined || identityAgent === 'SSH_AUTH_SOCK') agent = detectAgent(this.system);
    else if (identityAgent.toLowerCase() === 'none') agent = null;
    else agent = expandPath(identityAgent, tokens);

    return { host, port, user, auth: hop.auth, keyFiles, agent };
  }
}

export async function resolveHopsWith(hops: SshHop[], options: ResolveOptions): Promise<ResolvedSshHop[]> {
  if (hops.length === 0) throw configError('An SSH connection needs at least one hop');
  const resolver = new Resolver(await loadConfig(configFile(options), options.system), options.system);
  const resolved = hops.flatMap((hop, index) => resolver.expand(hop, [], index === 0));
  if (resolved.length > MAX_HOPS) {
    throw configError(`An SSH connection has at most ${MAX_HOPS} hops; this one needs ${resolved.length}`);
  }
  return resolved;
}

const isConcrete = (pattern: string) => pattern !== '' && !/[*?!]/.test(pattern);

export async function listConfigHostsWith(options: ResolveOptions): Promise<SshConfigHost[]> {
  const { system } = options;
  const blocks = await loadConfig(configFile(options), system);
  const aliases: string[] = [];
  for (const block of blocks) {
    for (const condition of block.conditions) {
      if (condition.kind !== 'host') continue;
      for (const pattern of condition.patterns.flatMap((entry) => entry.split(','))) {
        if (isConcrete(pattern) && !aliases.includes(pattern)) aliases.push(pattern);
      }
    }
  }
  const tokens = (alias: string) => ({
    homeDir: system.homeDir,
    localUser: system.localUser,
    host: alias,
    alias,
  });
  return aliases.map((alias) => {
    const { values, identityFiles } = compute(blocks, alias, null, system, false);
    const hostName = values.get('hostname');
    const port = values.get('port');
    const proxyJump = values.get('proxyjump');
    const safe = <T>(read: () => T, fallback: T): T => {
      try {
        return read();
      } catch {
        return fallback;
      }
    };
    return {
      alias,
      hostName: hostName === undefined ? null : safe(() => expandTokens(hostName, tokens(alias)), hostName),
      user: values.get('user') ?? null,
      port: port === undefined ? null : safe<number | null>(() => parsePort(port, alias), null),
      proxyJump: proxyJump === undefined || proxyJump.toLowerCase() === 'none' ? null : proxyJump,
      identityFiles: identityFiles.flatMap((file) => safe(() => [expandPath(file, tokens(alias))], [])),
    };
  });
}

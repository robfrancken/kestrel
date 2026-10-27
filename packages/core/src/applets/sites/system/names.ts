import { createHash } from 'node:crypto';

import { brand } from '@suite/brand';
import type { SystemStep } from '@suite/contracts';

import type { SystemChangeRow } from '#core/store/types';
import { windowsSystemProgram } from '#core/util/which';
import type { ChangePlan, Files } from './changes';
import { editHostsBlock } from './hosts';

// `.test` names (sites Phase 3 plan §3.2.2): what turning them on or off writes, by platform. macOS gets a resolver
// file and Linux with systemd-resolved a drop-in, both pointing `.test` at the responder on 127.0.0.1; elsewhere (Q7)
// the hosts file gets a block naming main sites only. Undo works from the record and removes a file only while its
// SHA-256 is still the one {brand} wrote; anything else is left, and shows as drifted.

export type NamesMechanism = 'resolverFile' | 'resolvedDropIn' | 'hostsBlock';

export const RESOLVER_FILE = '/etc/resolver/test';
export const resolvedDropIn = (): string =>
  `/etc/systemd/resolved.conf.d/60-${brand.executableName}-test.conf`;
export const hostsPath = (platform: NodeJS.Platform): string =>
  platform === 'win32' ? windowsSystemProgram('drivers\\etc\\hosts') : '/etc/hosts';
export const HOSTS_MARKER = `${brand.name} sites`;

/** The only files a `.test` names change may write on `platform`. */
export function namesPaths(platform: NodeJS.Platform): string[] {
  if (platform === 'darwin') return [RESOLVER_FILE];
  if (platform === 'win32') return [hostsPath(platform)];
  return [resolvedDropIn(), hostsPath(platform)];
}

/** systemd-resolved: /etc/resolv.conf resolves under /run/systemd/resolve/, and resolvectl exists. */
export function namesMechanism(
  platform: NodeJS.Platform,
  resolvConf: string | null,
  resolvectl: boolean,
): NamesMechanism {
  if (platform === 'darwin') return 'resolverFile';
  if (platform === 'linux' && resolvectl && resolvConf?.startsWith('/run/systemd/resolve/') === true)
    return 'resolvedDropIn';
  return 'hostsBlock';
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const COMMENT = `# Added by ${brand.name} for local sites' .test names. Undo it in ${brand.name}: System integration.`;
const RESTART_RESOLVED: SystemStep = {
  action: 'run',
  argv: ['systemctl', 'restart', 'systemd-resolved'],
  admin: true,
};

export interface NamesEnv {
  platform: NodeJS.Platform;
  dnsPort: number;
  /** What this computer would use now; an undo uses the record's. */
  mechanism: NamesMechanism;
  /** Main sites' `.test` names, for the hosts block. */
  mainNames: readonly string[];
  /** The files the plan reads (namesPaths and the record's), as they are now. */
  files: Files;
  recorded: SystemChangeRow | null;
}

function planApply(env: NamesEnv): ChangePlan {
  const base = { kind: 'testNames' as const, undo: false, mechanism: env.mechanism };
  if (env.mechanism === 'hostsBlock') {
    const file = hostsPath(env.platform);
    const current = env.files.get(file) ?? null;
    const names = [...new Set(env.mainNames)].sort();
    const content = editHostsBlock(current ?? '', names, HOSTS_MARKER);
    const step: SystemStep =
      current === null
        ? { action: 'writeFile', path: file, content, admin: true }
        : { action: 'replaceFile', path: file, content, expectSha256: sha256(current), admin: true };
    return {
      ...base,
      steps: [step],
      targets: [file],
      details: { names },
      verify: (files) => blockHolds(files.get(file) ?? null, names),
    };
  }
  const file = env.mechanism === 'resolverFile' ? RESOLVER_FILE : resolvedDropIn();
  const content =
    env.mechanism === 'resolverFile'
      ? `${COMMENT}\nnameserver 127.0.0.1\nport ${env.dnsPort}\n`
      : `${COMMENT}\n[Resolve]\nDNS=127.0.0.1:${env.dnsPort}\nDomains=~test\n`;
  const write: SystemStep = { action: 'writeFile', path: file, content, admin: true };
  return {
    ...base,
    steps: env.mechanism === 'resolverFile' ? [write] : [write, RESTART_RESOLVED],
    targets: [file],
    details: {},
    verify: (files) => files.get(file) === content,
  };
}

/** Whether `text` holds exactly the block for `names` (null: no block), its markers intact. */
function blockHolds(text: string | null, names: readonly string[] | null): boolean {
  if (text === null) return names === null;
  try {
    return editHostsBlock(text, names, HOSTS_MARKER) === text;
  } catch {
    return false;
  }
}

function planUndo(env: NamesEnv): ChangePlan {
  const recorded = env.recorded;
  const mechanism = (recorded?.mechanism as NamesMechanism | undefined) ?? env.mechanism;
  const base = { kind: 'testNames' as const, undo: true, mechanism, details: {} };
  if (recorded === null) return { ...base, steps: [], targets: [], verify: () => true };
  if (mechanism === 'hostsBlock') {
    const file = hostsPath(env.platform);
    const current = env.files.get(file) ?? null;
    let content: string | null = null;
    try {
      content = current === null ? null : editHostsBlock(current, null, HOSTS_MARKER);
    } catch {
      // Markers edited by hand: the block is no longer {brand}'s to remove.
    }
    if (current === null || content === null || content === current)
      return { ...base, steps: [], targets: [], verify: () => true };
    return {
      ...base,
      steps: [{ action: 'replaceFile', path: file, content, expectSha256: sha256(current), admin: true }],
      targets: [file],
      verify: (files) => blockHolds(files.get(file) ?? null, null),
    };
  }
  // Each file {brand} wrote, while it is still byte for byte what it wrote.
  const removable = recorded.steps.flatMap((step) => {
    if (step.action !== 'writeFile' || step.sha256 === undefined) return [];
    const current = env.files.get(step.path) ?? null;
    return current !== null && sha256(current) === step.sha256 ? [{ path: step.path, sha: step.sha256 }] : [];
  });
  const removals: SystemStep[] = removable.map(({ path, sha }) => ({
    action: 'removeFile',
    path,
    expectSha256: sha,
    admin: true,
  }));
  return {
    ...base,
    steps: mechanism === 'resolvedDropIn' && removals.length > 0 ? [...removals, RESTART_RESOLVED] : removals,
    targets: removable.map(({ path }) => path),
    verify: (files) => removable.every(({ path }) => (files.get(path) ?? null) === null),
  };
}

export const planTestNames = (undo: boolean, env: NamesEnv): ChangePlan =>
  undo ? planUndo(env) : planApply(env);

/** Whether what the record says {brand} wrote is no longer there as written. */
export function namesDrifted(recorded: SystemChangeRow, files: Files, platform: NodeJS.Platform): boolean {
  if (recorded.mechanism === 'hostsBlock')
    return !blockHolds(files.get(hostsPath(platform)) ?? null, recorded.details.names ?? []);
  return recorded.steps.some((step) => {
    if (step.action !== 'writeFile') return false;
    const current = files.get(step.path) ?? null;
    return current === null || sha256(current) !== step.sha256;
  });
}

import { brand } from '@suite/brand';
import { suiteError, type SystemStep } from '@suite/contracts';

import type { SystemChangeRow } from '#core/store/types';
import { windowsSystemProgram } from '#core/util/which';
import type { ChangePlan, Files } from './changes';
import { editHostsBlock, hasHostsBlock, stripHostsBlock } from './hosts';
import { sha256 } from './elevate';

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

/** resolved's stub resolver: in uplink mode (resolv.conf) lookups bypass resolved, and so would `.test`. */
const RESOLVED_STUB = '/run/systemd/resolve/stub-resolv.conf';

/** systemd-resolved: /etc/resolv.conf is resolved's stub file, and resolvectl exists. */
export function namesMechanism(
  platform: NodeJS.Platform,
  resolvConf: string | null,
  resolvectl: boolean,
): NamesMechanism {
  if (platform === 'darwin') return 'resolverFile';
  if (platform === 'linux' && resolvectl && resolvConf === RESOLVED_STUB) return 'resolvedDropIn';
  return 'hostsBlock';
}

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

const ownedByAnotherTool = (file: string) =>
  suiteError(
    'INVALID_INPUT',
    `Another tool owns ${file}, so ${brand.name} leaves it alone. .test names may already work through that tool; to use ${brand.name}'s, remove the file first.`,
    { data: { reason: 'ownedByAnotherTool', path: file } },
  );

/** Whether a resolver file or drop-in someone else wrote already sends `.test` to the responder. */
function pointsAtResponder(mechanism: NamesMechanism, text: string, port: number): boolean {
  return mechanism === 'resolverFile'
    ? /^\s*nameserver\s+127\.0\.0\.1\s*$/m.test(text) &&
        new RegExp(`^\\s*port\\s+${port}\\s*$`, 'm').test(text)
    : new RegExp(`^\\s*DNS=127\\.0\\.0\\.1:${port}\\s*$`, 'm').test(text) &&
        /^\s*Domains=~test\s*$/m.test(text);
}

/** The SHA-256 the record says {brand} wrote to `file`, if it did. */
const recordedSha = (recorded: SystemChangeRow | null, file: string): string | undefined =>
  recorded?.steps.find(
    (step) => (step.action === 'writeFile' || step.action === 'replaceFile') && step.path === file,
  )?.sha256;

function planApply(env: NamesEnv): ChangePlan {
  const base = { kind: 'testNames' as const, undo: false, mechanism: env.mechanism };
  // Another mechanism's files would be left behind: that one is undone first.
  if (env.recorded !== null && env.recorded.mechanism !== env.mechanism)
    throw suiteError(
      'INVALID_INPUT',
      'This computer now looks up .test names another way. Undo them first, then turn them on again.',
      { data: { reason: 'mechanismChanged' } },
    );
  if (env.mechanism === 'hostsBlock') {
    const file = hostsPath(env.platform);
    const current = env.files.get(file) ?? null;
    const names = [...new Set(env.mainNames)].sort();
    const content = editHostsBlock(current ?? '', names, HOSTS_MARKER);
    const step: SystemStep =
      current === null
        ? { action: 'writeFile', path: file, content, admin: true }
        : { action: 'replaceFile', path: file, content, expectSha256: sha256(current), admin: true };
    // Undo takes away a line ending it added before the block.
    const addedNewline =
      current !== null && current !== '' && !/[\r\n]$/.test(current) && !hasHostsBlock(current, HOSTS_MARKER);
    return {
      ...base,
      steps: [step],
      targets: [file],
      details: {
        names,
        ...(addedNewline || env.recorded?.details.addedNewline === true ? { addedNewline: true } : {}),
      },
      verify: (files) => blockHolds(files.get(file) ?? null, names),
    };
  }
  const file = env.mechanism === 'resolverFile' ? RESOLVER_FILE : resolvedDropIn();
  const content =
    env.mechanism === 'resolverFile'
      ? `${COMMENT}\nnameserver 127.0.0.1\nport ${env.dnsPort}\n`
      : `${COMMENT}\n[Resolve]\nDNS=127.0.0.1:${env.dnsPort}\nDomains=~test\n`;
  const current = env.files.get(file) ?? null;
  const restart = env.mechanism === 'resolvedDropIn' ? [RESTART_RESOLVED] : [];
  const holds = (files: Files) => files.get(file) === content;
  // The port the resolver points at, so the responder starts on it even when the setting moves before the record.
  const details = { dnsPort: env.dnsPort };
  if (current === null)
    return {
      ...base,
      steps: [{ action: 'writeFile', path: file, content, admin: true }, ...restart],
      targets: [file],
      details,
      verify: holds,
    };
  if (current === content) return { ...base, steps: [], targets: [file], details, verify: holds };
  // {brand}'s own file, from an earlier apply (another port): replaced only while it is still those bytes.
  if (recordedSha(env.recorded, file) === sha256(current))
    return {
      ...base,
      steps: [
        { action: 'replaceFile', path: file, content, expectSha256: sha256(current), admin: true },
        ...restart,
      ],
      targets: [file],
      details,
      verify: holds,
    };
  // Someone else's file: used as it is when it already points at the responder, never taken over.
  if (pointsAtResponder(env.mechanism, current, env.dnsPort))
    return {
      ...base,
      steps: [],
      targets: [file],
      details,
      verify: (files) => pointsAtResponder(env.mechanism, files.get(file) ?? '', env.dnsPort),
    };
  throw ownedByAnotherTool(file);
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
      // Only the markers and the lines {brand} wrote: a line the user added inside the block stays.
      content =
        current === null
          ? null
          : stripHostsBlock(
              current,
              recorded.details.names ?? [],
              HOSTS_MARKER,
              recorded.details.addedNewline === true,
            );
    } catch {
      // Markers edited by hand: the block is no longer {brand}'s to remove.
    }
    if (current === null || content === null || content === current)
      return { ...base, steps: [], targets: [], verify: () => true };
    return {
      ...base,
      steps: [{ action: 'replaceFile', path: file, content, expectSha256: sha256(current), admin: true }],
      targets: [file],
      verify: (files) => {
        const now = files.get(file) ?? null;
        return now !== null && !hasHostsBlock(now, HOSTS_MARKER);
      },
    };
  }
  // Each file {brand} wrote, while it is still byte for byte what it wrote.
  const removable = recorded.steps.flatMap((step) => {
    if ((step.action !== 'writeFile' && step.action !== 'replaceFile') || step.sha256 === undefined)
      return [];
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
    if (step.action !== 'writeFile' && step.action !== 'replaceFile') return false;
    const current = files.get(step.path) ?? null;
    return current === null || sha256(current) !== step.sha256;
  });
}

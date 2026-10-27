import { X509Certificate } from 'node:crypto';

import type { ApprovalRequest, SiteBranch, SystemStep } from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { createCa } from '#core/applets/sites/system/ca';
import type { ElevationOutcome } from '#core/applets/sites/system/elevate';
import { systemService, type SystemServiceDeps } from '#core/applets/sites/system/changes';
import { createMemoryStore } from '#core/store/memory';
import type { SiteRecordDraft } from '#core/store/types';

// A fake computer for the system-change tests: files in a map, an elevation that applies the steps it is given (or
// cancels, fails, or "succeeds" without writing), and a record of every approval, prompt and responder call. WP 13.16d
// adds the user's own steps (trust on macOS and Windows, NSS on Linux), the commands that read trust back, a local CA,
// the ports probe and the two port settings. Nothing here touches the real system.

export const NOW = new Date('2026-10-27T10:00:00.000Z');
export const ORIGIN = { windowId: 1 } as unknown as OriginPort;

export const siteDraft = (name: string, branch: SiteBranch | null = null): SiteRecordDraft => ({
  name,
  slug: name,
  rootPath: `/projects/${name}`,
  projectId: null,
  environmentKey: null,
  phpSetting: 'auto',
  processes: {},
  branch,
});

export const branchOf = (mainSiteId: string): SiteBranch => ({
  name: 'feature/x',
  slug: 'feature-x',
  ref: 'refs/heads/feature/x',
  head: { sha: 'a'.repeat(40), subject: 'x', fetchedAt: null },
  mainSiteId,
  worktreePath: '/projects/shop.worktrees/feature-x',
  database: null,
  run: null,
});

export interface WorldOptions {
  platform: NodeJS.Platform;
  files?: Record<string, string>;
  resolvConf?: string | null;
  resolvectl?: boolean;
  pkexec?: boolean;
  /** Files that exist but can't be read (EACCES). */
  unreadable?: string[];
  /** Paths that exist besides `files` (tools, anchors folders). */
  exists?: string[];
  /** NSS databases found in the user's home. */
  nss?: string[];
  /** Ports another program holds. */
  busyPorts?: number[];
  /** The secret backend is Linux's basic_text. */
  weakSecrets?: boolean;
}

export function systemWorld(options: WorldOptions) {
  const store = createMemoryStore();
  const files = new Map(Object.entries(options.files ?? {}));
  const calls = {
    elevate: [] as (readonly SystemStep[])[],
    user: [] as (readonly SystemStep[])[],
    approve: [] as ApprovalRequest[],
    changed: [] as string[],
    responder: [] as string[],
    destroyed: 0,
  };
  /** The certificates the fake trust stores hold, by store name: what the read-back commands report. */
  const trusted = new Set<string>();
  const ca = {
    current: realCa() as { fingerprint: string; rootPem: string; serial: string; sha1: string } | null,
  };
  const elevation = {
    outcome: 'done' as ElevationOutcome,
    writes: true,
    userOutcome: 'done' as ElevationOutcome,
  };
  const deps: SystemServiceDeps = {
    store,
    platform: options.platform,
    read: (file) =>
      options.unreadable?.includes(file)
        ? Promise.reject(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }))
        : Promise.resolve(files.get(file) ?? null),
    probe: {
      resolvConf: () => Promise.resolve(options.resolvConf ?? null),
      resolvectl: () => Promise.resolve(options.resolvectl ?? false),
      pkexec: () => Promise.resolve(options.pkexec ?? true),
      exists: (file) => Promise.resolve(files.has(file) || (options.exists ?? []).includes(file)),
      nssDatabases: () => Promise.resolve(options.nss ?? []),
      portFree: (port) => Promise.resolve(!(options.busyPorts ?? []).includes(port)),
    },
    runUser(userSteps) {
      calls.user.push(userSteps);
      applySteps(files, userSteps);
      for (const step of userSteps) if (step.action === 'run') trustCommand(trusted, step.argv);
      return Promise.resolve(elevation.userOutcome);
    },
    command: (argv) => Promise.resolve(readBack(trusted, argv)),
    ca: {
      stored: () => ca.current,
      ensure() {
        ca.current ??= realCa('rotated');
        return Promise.resolve({ fingerprint: ca.current.fingerprint, rootPem: ca.current.rootPem });
      },
      destroy() {
        calls.destroyed += 1;
        ca.current = null;
        return Promise.resolve();
      },
    },
    secretsWeak: () => Promise.resolve(options.weakSecrets ?? false),
    setPorts(router, https) {
      store.settings.set('sites.routerPort', router);
      store.settings.set('sites.httpsPort', https);
    },
    home:
      options.platform === 'win32'
        ? 'C:\\Users\\ana'
        : options.platform === 'darwin'
          ? '/Users/ana'
          : '/home/ana',
    dataDir:
      options.platform === 'win32'
        ? 'C:\\Users\\ana\\AppData\\Roaming\\suite'
        : options.platform === 'darwin'
          ? '/Users/ana/Library/Application Support/suite'
          : '/home/ana/.config/suite',
    elevate(steps) {
      calls.elevate.push(steps);
      if (elevation.outcome === 'done' && elevation.writes) applySteps(files, steps);
      return Promise.resolve(elevation.outcome);
    },
    approve(request) {
      calls.approve.push(request);
      return Promise.resolve();
    },
    responder: {
      start(port) {
        calls.responder.push(`start ${port}`);
        return Promise.resolve();
      },
      stop() {
        calls.responder.push('stop');
        return Promise.resolve();
      },
    },
    changed: (kind) => void calls.changed.push(kind),
    now: () => NOW,
  };
  return { store, files, calls, elevation, deps, trusted, ca, system: systemService(deps) };
}

/** A real self-signed root (so its serial and SHA-1 can be read), made once per label. */
const roots = new Map<string, { fingerprint: string; rootPem: string; serial: string; sha1: string }>();
export function realCa(label = 'first') {
  let found = roots.get(label);
  if (!found) {
    const made = createCa(NOW, `suite local sites CA (${label})`);
    const x509 = new X509Certificate(made.rootPem);
    found = {
      fingerprint: made.fingerprint,
      rootPem: made.rootPem,
      serial: x509.serialNumber.toUpperCase(),
      sha1: x509.fingerprint.replaceAll(':', '').toUpperCase(),
    };
    roots.set(label, found);
  }
  return found;
}

/** What a trust command does to the fake stores: add or remove the certificate it names. */
function trustCommand(trusted: Set<string>, argv: readonly string[]): void {
  const [tool, ...args] = argv;
  const after = (flag: string) => args[args.indexOf(flag) + 1]!;
  if (tool?.endsWith('security') && args[0] === 'add-trusted-cert')
    trusted.add(`keychain:${pemSha1(args.at(-1)!)}`);
  if (tool?.endsWith('security') && args[0] === 'delete-certificate')
    trusted.delete(`keychain:${after('-Z')}`);
  if (tool?.endsWith('certutil.exe') && args[1] === '-addstore') trusted.add(`root:${pemSha1(args[3]!)}`);
  if (tool?.endsWith('certutil.exe') && args[1] === '-delstore') trusted.delete(`root:${args[3]!}`);
  if (tool === '/usr/bin/certutil' && args.includes('-A')) trusted.add(`nss:${args[1]!}:${after('-n')}`);
  if (tool === '/usr/bin/certutil' && args.includes('-D')) trusted.delete(`nss:${args[1]!}:${after('-n')}`);
}

/** The read-back commands: which certificates the fake stores list. */
function readBack(trusted: Set<string>, argv: readonly string[]): { code: number | null; stdout: string } {
  const [tool, ...args] = argv;
  if (tool?.endsWith('security'))
    return {
      code: 0,
      stdout: [...trusted]
        .filter((key) => key.startsWith('keychain:'))
        .map((key) => `SHA-1 hash: ${key.slice('keychain:'.length)}\n`)
        .join(''),
    };
  if (tool?.endsWith('certutil.exe')) return { code: trusted.has(`root:${args[3]!}`) ? 0 : 1, stdout: '' };
  if (tool === '/usr/bin/certutil')
    return { code: trusted.has(`nss:${args[1]!}:${args[args.indexOf('-n') + 1]!}`) ? 0 : 255, stdout: '' };
  return { code: 1, stdout: '' };
}

/** The PEM files the fake reads by path: the CA's root, written by a user step first. */
const pems = new Map<string, string>();
export const notePem = (file: string, pem: string) => void pems.set(file, pem);
const pemOf = (file: string): X509Certificate => new X509Certificate(pems.get(file) ?? realCa().rootPem);
const pemSha1 = (file: string) => pemOf(file).fingerprint.replaceAll(':', '').toUpperCase();

/** What a successful elevated script does to the files. */
export function applySteps(files: Map<string, string>, steps: readonly SystemStep[]): void {
  for (const step of steps) {
    if (step.action === 'writeFile' || step.action === 'replaceFile') {
      files.set(step.path, step.content);
      if (step.content.startsWith('-----BEGIN CERTIFICATE-----')) notePem(step.path, step.content);
    } else if (step.action === 'removeFile') files.delete(step.path);
    // `sysctl -w key=value` changes the value /proc shows.
    else if (step.argv[0] === 'sysctl' && step.argv[1] === '-w') {
      const [key, value] = step.argv[2]!.split('=');
      files.set(`/proc/sys/${key!.replaceAll('.', '/')}`, `${value}\n`);
    }
  }
}

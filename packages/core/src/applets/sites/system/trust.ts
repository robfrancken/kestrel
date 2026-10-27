import { X509Certificate } from 'node:crypto';
import path from 'node:path';

import { brand } from '@suite/brand';
import { suiteError, type SystemMechanism, type SystemStep } from '@suite/contracts';

import type { SystemChangeRow } from '#core/store/types';
import { windowsSystemProgram } from '#core/util/which';
import type { ChangePlan, Files } from './changes';
import { sha256 } from './elevate';

// Trusting the local CA (sites Phase 3 plan §3.2.3, WP 13.16d). macOS and Windows trust it for the user alone, with
// no admin: the login keychain and the current user's root store, each behind the OS's own prompt. Linux has no
// per-user store, so the root goes into the system store behind one elevated script, then into each NSS database
// (Firefox, Chromium) as the user. The root reaches root inside the script, as base64, written to a root-owned file
// whose hash the script checks before the update tool runs: root never reads a file the user can write. Undo works
// from the record (the fingerprint, serial and SHA-1 the trust was given to), never from the CA as it is now.

export type TrustMechanism = Extract<SystemMechanism, 'userKeychain' | 'userRootStore' | 'systemStore'>;

/**
 * The CA's nickname in each NSS database, with its fingerprint's start: `-D -n` deletes by nickname, so two CAs under
 * one name would block Undo (security review of #348).
 */
export const nssName = (fingerprint: string): string => `${brand.name} sites CA ${fingerprint.slice(0, 16)}`;
/** NSS's tool (libnss3-tools, nss-tools): with none, NSS databases are left alone, and the change says so. */
export const NSS_CERTUTIL = '/usr/bin/certutil';
const SECURITY = '/usr/bin/security';
const certutilWindows = (): string => windowsSystemProgram('certutil.exe');

/** A Linux system store: where the anchor goes, the tool that rebuilds the store, and what says it is there. */
export interface LinuxStore {
  anchor: string;
  update: string[];
}

const anchorName = (extension: 'crt' | 'pem'): string => `${brand.executableName}-sites.${extension}`;

/** In the order they are tried: the tool and the anchors folder must both exist. */
const LINUX_STORES: readonly (LinuxStore & { tool: string; folder: string })[] = [
  // Debian, Ubuntu
  {
    tool: '/usr/sbin/update-ca-certificates',
    folder: '/usr/local/share/ca-certificates',
    anchor: `/usr/local/share/ca-certificates/${anchorName('crt')}`,
    update: ['update-ca-certificates'],
  },
  // openSUSE
  {
    tool: '/usr/sbin/update-ca-certificates',
    folder: '/etc/pki/trust/anchors',
    anchor: `/etc/pki/trust/anchors/${anchorName('pem')}`,
    update: ['update-ca-certificates'],
  },
  // Fedora, RHEL
  {
    tool: '/usr/bin/update-ca-trust',
    folder: '/etc/pki/ca-trust/source/anchors',
    anchor: `/etc/pki/ca-trust/source/anchors/${anchorName('pem')}`,
    update: ['update-ca-trust', 'extract'],
  },
  // Arch: the anchor is written in place, as root, so `trust anchor --store` never reads a file the user can write.
  {
    tool: '/usr/bin/trust',
    folder: '/etc/ca-certificates/trust-source/anchors',
    anchor: `/etc/ca-certificates/trust-source/anchors/${anchorName('pem')}`,
    update: ['trust', 'extract-compat'],
  },
];

/** The Linux system store this computer has, by the tools present; null when none of them is there. */
export async function linuxStore(exists: (file: string) => Promise<boolean>): Promise<LinuxStore | null> {
  for (const store of LINUX_STORES)
    if ((await exists(store.tool)) && (await exists(store.folder)))
      return { anchor: store.anchor, update: store.update };
  return null;
}

/** The only system files a trust change may write: the anchors. */
export function trustPaths(platform: NodeJS.Platform): string[] {
  return platform === 'linux' ? LINUX_STORES.map((store) => store.anchor) : [];
}

export function trustMechanism(platform: NodeJS.Platform): TrustMechanism {
  return platform === 'darwin' ? 'userKeychain' : platform === 'win32' ? 'userRootStore' : 'systemStore';
}

/** The user's copy of the root for the trust tools: public data, written 0600, removed by the same change. */
export function caPemPath(platform: NodeJS.Platform, dataDir: string, fingerprint: string): string {
  return (platform === 'win32' ? path.win32 : path.posix).join(dataDir, 'sites', `ca-${fingerprint}.pem`);
}

/** The root's serial and SHA-1 (upper-case hex), which certutil and security name it by. */
export function rootIds(rootPem: string): { serial: string; sha1: string } {
  const x509 = new X509Certificate(rootPem);
  return {
    serial: x509.serialNumber.toUpperCase(),
    sha1: x509.fingerprint.replaceAll(':', '').toUpperCase(),
  };
}

export interface TrustEnv {
  platform: NodeJS.Platform;
  home: string;
  dataDir: string;
  /** The CA as it is now (ensure's fingerprint and root); null once it is gone. */
  ca: { fingerprint: string; rootPem: string } | null;
  /** Linux: the system store found; null elsewhere, or when there is none. */
  store: LinuxStore | null;
  /**
   * Linux, when NSS's certutil exists: for Turn on the NSS databases found, for Undo the recorded ones that still list
   * the CA. Empty otherwise.
   */
  nss: readonly string[];
  /** Whether NSS's certutil exists (Linux). */
  certutil: boolean;
  /** macOS and Windows, for Undo: whether the user's store lists the recorded root now (userStoreLists). */
  listed: boolean;
  /** The files the plan reads (the anchors), as they are now. */
  files: Files;
  recorded: SystemChangeRow | null;
  /** Runs a read-only command as the user, to read the trust back. */
  command: (argv: readonly string[]) => Promise<{ code: number | null; stdout: string }>;
}

const keychain = (home: string): string => path.posix.join(home, 'Library', 'Keychains', 'login.keychain-db');

/** The root written for the user's tools, the commands that use it, then the copy removed. */
function withPem(pem: string, rootPem: string, commands: SystemStep[]): SystemStep[] {
  return [
    { action: 'writeFile', path: pem, content: rootPem, admin: false },
    ...commands,
    { action: 'removeFile', path: pem, expectSha256: sha256(rootPem), admin: false },
  ];
}

const unsupportedDistro = () =>
  suiteError(
    'INVALID_INPUT',
    `${brand.name} can’t find this Linux distribution’s certificate store (update-ca-certificates, update-ca-trust or trust).`,
    { data: { reason: 'unsupportedDistro' } },
  );

const noCa = () => suiteError('INTERNAL', 'The local CA isn’t there to trust');

/** Whether an NSS database lists the CA with this fingerprint under {brand}'s nickname. */
const nssLists = async (command: TrustEnv['command'], db: string, fingerprint: string): Promise<boolean> =>
  (await command([NSS_CERTUTIL, '-d', `sql:${db}`, '-L', '-n', nssName(fingerprint)])).code === 0;

/** The NSS databases among `dbs` that list the CA now: Undo leaves out one the user cleaned or deleted. */
export async function nssListing(
  dbs: readonly string[],
  command: TrustEnv['command'],
  fingerprint: string,
): Promise<string[]> {
  const listed = await Promise.all(dbs.map((db) => nssLists(command, db, fingerprint)));
  return dbs.filter((_db, index) => listed[index]);
}

/**
 * macOS and Windows: whether the user's own store lists the root with this SHA-1. Undo removes only what is there, so
 * a certificate the user removed by hand never makes Undo fail, and the CA's key is still destroyed (#348).
 */
export async function userStoreLists(
  platform: NodeJS.Platform,
  home: string,
  sha1: string,
  command: TrustEnv['command'],
): Promise<boolean> {
  if (platform === 'darwin') {
    const { stdout } = await command([SECURITY, 'find-certificate', '-a', '-Z', keychain(home)]);
    return new RegExp(`^SHA-1 hash: ${sha1}$`, 'im').test(stdout);
  }
  if (platform === 'win32')
    return (await command([certutilWindows(), '-user', '-store', 'Root', sha1])).code === 0;
  return false;
}

function planApply(env: TrustEnv): ChangePlan {
  if (env.ca === null) throw noCa();
  const { fingerprint, rootPem } = env.ca;
  const { serial, sha1 } = rootIds(rootPem);
  const mechanism = trustMechanism(env.platform);
  const base = { kind: 'caTrust' as const, undo: false, mechanism, details: { fingerprint, serial, sha1 } };
  const pem = caPemPath(env.platform, env.dataDir, fingerprint);
  if (env.platform === 'darwin') {
    const chain = keychain(env.home);
    return {
      ...base,
      steps: withPem(pem, rootPem, [
        {
          action: 'run',
          // For TLS only: without -p, trustRoot covers code signing and S/MIME too (#348).
          argv: [SECURITY, 'add-trusted-cert', '-r', 'trustRoot', '-p', 'ssl', '-k', chain, pem],
          admin: false,
        },
      ]),
      targets: [],
      verify: () => userStoreLists(env.platform, env.home, sha1, env.command),
    };
  }
  if (env.platform === 'win32') {
    return {
      ...base,
      steps: withPem(pem, rootPem, [
        { action: 'run', argv: [certutilWindows(), '-user', '-addstore', 'Root', pem], admin: false },
      ]),
      targets: [],
      verify: () => userStoreLists(env.platform, env.home, sha1, env.command),
    };
  }
  if (env.store === null) throw unsupportedDistro();
  const { anchor, update } = env.store;
  const current = env.files.get(anchor) ?? null;
  const recordedSha = env.recorded?.steps.find(
    (step) => step.admin && 'path' in step && step.path === anchor,
  )?.sha256;
  let write: SystemStep;
  if (current === null) write = { action: 'writeFile', path: anchor, content: rootPem, admin: true };
  // {brand}'s own anchor, replaced only while it is still those bytes: this CA's root (a run cut short, so the
  // anchor is recorded for Undo), or an earlier CA's that was recorded.
  else if (current === rootPem || recordedSha === sha256(current))
    write = {
      action: 'replaceFile',
      path: anchor,
      content: rootPem,
      expectSha256: sha256(current),
      admin: true,
    };
  else
    throw suiteError('INVALID_INPUT', `Another tool owns ${anchor}, so ${brand.name} leaves it alone.`, {
      data: { reason: 'ownedByAnotherTool', path: anchor },
    });
  const admin: SystemStep[] = [write, { action: 'run', argv: [...update], admin: true }];
  const nss = env.certutil ? [...env.nss] : [];
  const user =
    nss.length === 0
      ? []
      : withPem(
          pem,
          rootPem,
          nss.map((db) => ({
            action: 'run' as const,
            argv: [NSS_CERTUTIL, '-d', `sql:${db}`, '-A', '-t', 'C,,', '-n', nssName(fingerprint), '-i', pem],
            admin: false,
          })),
        );
  return {
    ...base,
    details: { ...base.details, nss },
    steps: [...admin, ...user],
    targets: [anchor],
    verify: async (files) => {
      if (files.get(anchor) !== rootPem) return false;
      return (await nssListing(nss, env.command, fingerprint)).length === nss.length;
    },
    // A later step failed: the NSS databases that list the CA all the same are recorded, so Undo finds them.
    readBack: async () => ({ ...base.details, nss: await nssListing(nss, env.command, fingerprint) }),
  };
}

function planUndo(env: TrustEnv): ChangePlan {
  const recorded = env.recorded;
  const mechanism = (recorded?.mechanism as TrustMechanism | undefined) ?? trustMechanism(env.platform);
  const base = { kind: 'caTrust' as const, undo: true, mechanism, details: {} };
  if (recorded === null) return { ...base, steps: [], targets: [], verify: () => true };
  const { fingerprint, serial, sha1 } = recorded.details;
  if (fingerprint === undefined || serial === undefined || sha1 === undefined)
    throw suiteError('INTERNAL', 'The record of the CA’s trust is incomplete');
  // macOS and Windows: the recorded root, by its SHA-1, while the user's store still lists it. On macOS `-t` removes
  // its trust settings with it, behind one prompt.
  if (env.platform === 'darwin' || env.platform === 'win32') {
    const remove: SystemStep =
      env.platform === 'darwin'
        ? {
            action: 'run',
            argv: [SECURITY, 'delete-certificate', '-t', '-Z', sha1, keychain(env.home)],
            admin: false,
          }
        : { action: 'run', argv: [certutilWindows(), '-user', '-delstore', 'Root', sha1], admin: false };
    return {
      ...base,
      steps: env.listed ? [remove] : [],
      targets: [],
      verify: async () => !(await userStoreLists(env.platform, env.home, sha1, env.command)),
    };
  }
  // The anchor, while it is still the one written; each recorded NSS database, while certutil is there.
  const written = recorded.steps.find(
    (step) =>
      step.admin &&
      (step.action === 'writeFile' || step.action === 'replaceFile') &&
      step.sha256 !== undefined,
  );
  const anchor = written !== undefined && 'path' in written ? written.path : null;
  const store = LINUX_STORES.find((candidate) => candidate.anchor === anchor);
  const current = anchor === null ? null : (env.files.get(anchor) ?? null);
  const ours = anchor !== null && current !== null && sha256(current) === written?.sha256;
  const admin: SystemStep[] =
    ours && store !== undefined
      ? [
          { action: 'removeFile', path: anchor, expectSha256: sha256(current), admin: true },
          { action: 'run', argv: [...store.update], admin: true },
        ]
      : [];
  const nss = env.certutil ? env.nss.filter((db) => recorded.details.nss?.includes(db) === true) : [];
  const user: SystemStep[] = nss.map((db) => ({
    action: 'run',
    argv: [NSS_CERTUTIL, '-d', `sql:${db}`, '-D', '-n', nssName(fingerprint)],
    admin: false,
  }));
  return {
    ...base,
    steps: [...admin, ...user],
    targets: ours ? [anchor] : [],
    verify: async (files) => {
      if (ours && (files.get(anchor) ?? null) !== null) return false;
      return (await nssListing(nss, env.command, fingerprint)).length === 0;
    },
  };
}

/** Turning the CA's trust on, or undoing it from the record. */
export const trustPlan = (undo: boolean, env: TrustEnv): ChangePlan =>
  undo ? planUndo(env) : planApply(env);

/** Linux: whether the anchor {brand} wrote is no longer there as written (the user's copy of the root is meant to go). */
export function trustDrifted(recorded: SystemChangeRow, files: Files): boolean {
  return recorded.steps.some((step) => {
    if (!step.admin || (step.action !== 'writeFile' && step.action !== 'replaceFile')) return false;
    const current = files.get(step.path) ?? null;
    return current === null || sha256(current) !== step.sha256;
  });
}

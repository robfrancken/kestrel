import { createHash } from 'node:crypto';

import { brand } from '@suite/brand';
import {
  MAX_SYSTEM_FILE_BYTES,
  PREVIEW_TTL_MS,
  SYSTEM_CHANGE_KINDS,
  suiteError,
  type ApprovalRequest,
  type SystemChange,
  type SystemChangeKind,
  type SystemMechanism,
  type SystemPreview,
  type SystemProblem,
  type SystemStep,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import type { AppStore, RecordedSystemStep, SystemChangeDetails, SystemChangeRow } from '#core/store/types';
import { siteHost } from '../branches/names';
import { canonical } from '../branches/job';
import { renderScript, sha256, SystemChangeError, type ElevationOutcome } from './elevate';
import { isHostsName } from './hosts';
import { namesDrifted, namesMechanism, namesPaths, planTestNames, type NamesMechanism } from './names';
import { PORT_START, portsDrifted, portsPaths, portsPlan, setLowPorts, sysctlDropIn } from './ports';
import {
  linuxStore,
  NSS_CERTUTIL,
  nssListing,
  trustDrifted,
  userStoreLists,
  trustMechanism,
  trustPaths,
  trustPlan,
} from './trust';

// The system-change engine (sites Phase 3 plan §3.2.1). A preview shows the exact steps and their hash. Apply and
// Undo plan again from what is on disk now, refuse a hash that differs (PREVIEW_REQUIRED), ask the provision rung
// (confirm on local, Q14), then run the admin steps behind one OS prompt. Nothing is recorded until the result reads
// back right without admin. Undo works from the record. Where {brand} can't ask for admin (Linux without pkexec), the
// preview carries the script for the user to run, and Check records the preview they ran. WP 13.16c plans `.test`
// names; WP 13.16d the CA's trust (trust.ts) and ports 80 and 443 (ports.ts). Steps that need no admin (trust on macOS
// and Windows, NSS databases on Linux) run as the user after the elevated script, and Undo of the trust destroys the
// CA's key. Ports off Linux need no system change: that row moves the router's two settings, with no prompt.

export type Files = ReadonlyMap<string, string | null>;

/** One planned change: its steps, the files to read back, and whether they read back right. */
export interface ChangePlan {
  kind: SystemChangeKind;
  undo: boolean;
  /** Null: no system change at all (ports 80 and 443 off Linux), only settings. */
  mechanism: SystemMechanism | null;
  steps: SystemStep[];
  targets: string[];
  details: SystemChangeDetails;
  /** Reads the result back without admin: the files, and for trust the store's own listing. */
  verify(files: Files): boolean | Promise<boolean>;
  /** The details as they read back after a run stopped part way (trust: the NSS databases that list the CA). */
  readBack?(): Promise<SystemChangeDetails>;
}

/** Every system file a change may write on `platform`: what the elevated script accepts, and nothing else. */
export function systemPaths(platform: NodeJS.Platform): string[] {
  return [...namesPaths(platform), ...trustPaths(platform), ...(platform === 'linux' ? portsPaths() : [])];
}

/** Whether a plan's admin files read back as it leaves them: the script the user ran has done its part. */
function adminDone(planned: ChangePlan, files: Files): boolean {
  return planned.steps.every((step) => {
    if (!step.admin || step.action === 'run') return true;
    const current = files.get(step.path) ?? null;
    return step.action === 'removeFile' ? current === null : current === step.content;
  });
}

/** What a preview binds: SHA-256 of the canonical JSON of the kind, the direction, the mechanism and the steps. */
export const previewHash = (plan: ChangePlan): string =>
  createHash('sha256')
    .update(canonical({ kind: plan.kind, undo: plan.undo, mechanism: plan.mechanism, steps: plan.steps }))
    .digest('hex');

export interface SystemServiceDeps {
  store: Pick<AppStore, 'siteSystemChanges' | 'sites' | 'projects' | 'settings'>;
  platform: NodeJS.Platform;
  /** A system file's text, read as the user; null when it doesn't exist or can't be read. */
  read(file: string): Promise<string | null>;
  probe: {
    /** /etc/resolv.conf's real path. */
    resolvConf(): Promise<string | null>;
    resolvectl(): Promise<boolean>;
    pkexec(): Promise<boolean>;
    /** Whether a file or folder exists: a trust tool, an anchors folder. */
    exists: (file: string) => Promise<boolean>;
    /** The user's NSS databases (folders holding cert9.db): ~/.pki/nssdb and Firefox's profiles. */
    nssDatabases(): Promise<string[]>;
    /** Whether {brand} could listen on this loopback port now. */
    portFree: (port: number) => Promise<boolean>;
  };
  /** Runs the admin steps behind one OS prompt. */
  elevate(steps: readonly SystemStep[], prompt: string): Promise<ElevationOutcome>;
  /** Runs the steps that need no admin, as the user, in order; the OS may ask in its own dialog. */
  runUser(steps: readonly SystemStep[]): Promise<ElevationOutcome>;
  /** Runs a read-only command as the user, to read trust back. */
  command: (argv: readonly string[]) => Promise<{ code: number | null; stdout: string }>;
  /**
   * The local CA: stored() as it is (null without one), ensure() making it first for a preview's fingerprint and root
   * (never the key), destroy() when its trust is undone.
   */
  ca: {
    stored(): { fingerprint: string; rootPem: string } | null;
    ensure(): Promise<{ fingerprint: string; rootPem: string }>;
    destroy(): Promise<void>;
  };
  /** Whether main's secret backend is weak (Linux basic_text), which the CA's key would be stored with. */
  secretsWeak(): Promise<boolean>;
  /** Sets sites.routerPort and sites.httpsPort, and tells every window. */
  setPorts: (router: number, https: number) => void;
  home: string;
  dataDir: string;
  approve(request: ApprovalRequest, origin: OriginPort, signal?: AbortSignal): Promise<unknown>;
  /** The `.test` responder: on while a resolver points at it. */
  responder: { start(port: number): Promise<void>; stop(): Promise<void> };
  /** sites.system.changed, and every site's routes and URL. */
  changed(kind: SystemChangeKind): void;
  now(): Date;
}

export interface SystemService {
  list(): Promise<SystemChange[]>;
  preview(kind: SystemChangeKind, undo: boolean): Promise<SystemPreview>;
  apply(
    kind: SystemChangeKind,
    hash: string,
    origin: OriginPort,
    signal?: AbortSignal,
  ): Promise<SystemChange>;
  undo(kind: SystemChangeKind, hash: string, origin: OriginPort, signal?: AbortSignal): Promise<SystemChange>;
  /**
   * After the user ran a preview's script themselves (a change with admin steps and no way to ask for admin): records
   * it if it reads back right. The user's own steps run after the provision approval, as apply's do.
   */
  check(
    kind: SystemChangeKind,
    hash: string,
    origin: OriginPort,
    signal?: AbortSignal,
  ): Promise<SystemChange>;
  /** At start: the responder runs again when a resolver points at it. */
  start(): Promise<void>;
  close(): Promise<void>;
}

const LABELS: Record<SystemChangeKind, string> = {
  testNames: '.test names',
  caTrust: 'the local CA’s trust',
  lowPorts: 'ports 80 and 443',
};

const PROBLEMS: Record<Exclude<ElevationOutcome, 'done'>, SystemProblem> = {
  cancelled: 'elevationCancelled',
  manual: 'noElevation',
  changedOutside: 'changedOutside',
  failed: 'elevationFailed',
};

const RESOLVERS: readonly SystemMechanism[] = ['resolverFile', 'resolvedDropIn'];
/** How many previews Check can name: one per kind and direction is plenty. */
const MAX_PREVIEWS = 16;

const previewRequired = (kind: SystemChangeKind) =>
  suiteError('PREVIEW_REQUIRED', 'The change differs from the preview. Review it again.', {
    data: { riskClass: 'provision', target: kind, reason: 'mismatch' },
  });

export function systemService(deps: SystemServiceDeps): SystemService {
  const { store, platform } = deps;
  const ports = { portFree: deps.probe.portFree, setPorts: deps.setPorts };
  /** The previews shown lately, by hash, so Check records the one the user ran. */
  const previews = new Map<string, { plan: ChangePlan; at: number }>();

  /** The files as they are now. A file that exists but can't be read stops the plan: it is never taken as missing. */
  /** The port a resolver record points at; a record from before it kept one, the setting (held while it's on). */
  function responderPort(recorded: SystemChangeRow): number {
    return recorded.details.dnsPort ?? store.settings.get()['sites.dnsPort'];
  }

  async function snapshot(paths: readonly string[]): Promise<Map<string, string | null>> {
    const unique = [...new Set(paths)];
    const texts = await Promise.all(
      unique.map((file) =>
        deps.read(file).catch(() => {
          throw suiteError('IO_ERROR', `${brand.name} can't read ${file}, so it changes nothing there.`);
        }),
      ),
    );
    return new Map(unique.map((file, index) => [file, texts[index] ?? null]));
  }

  /** Every site's `.test` name, and main sites' alone. */
  function testNames(): { all: string[]; main: string[] } {
    const all: string[] = [];
    const main: string[] = [];
    for (const record of store.sites.list()) {
      const name = siteHost(record, store).replace(/\.localhost$/, '.test');
      if (!isHostsName(name)) continue;
      all.push(name);
      if (record.branch === null) main.push(name);
    }
    return { all, main };
  }

  async function mechanismNow(): Promise<NamesMechanism> {
    if (platform !== 'linux') return namesMechanism(platform, null, false);
    const [resolvConf, resolvectl] = await Promise.all([deps.probe.resolvConf(), deps.probe.resolvectl()]);
    return namesMechanism(platform, resolvConf, resolvectl);
  }

  /**
   * NSS's certutil, and the databases a trust change touches: every one found for Turn on, the recorded ones that still
   * list the CA for Undo; none without certutil (Linux).
   */
  async function nssNow(undo: boolean): Promise<{ certutil: boolean; nss: string[] }> {
    if (platform !== 'linux' || !(await deps.probe.exists(NSS_CERTUTIL))) return { certutil: false, nss: [] };
    if (!undo) return { certutil: true, nss: await deps.probe.nssDatabases() };
    const { nss = [], fingerprint } = store.siteSystemChanges.get('caTrust')?.details ?? {};
    return {
      certutil: true,
      nss: fingerprint === undefined ? [] : await nssListing(nss, deps.command, fingerprint),
    };
  }

  async function planTrust(undo: boolean): Promise<ChangePlan> {
    const recorded = store.siteSystemChanges.get('caTrust');
    // A preview of Turn on makes the CA, so it can show the root's fingerprint; Undo never makes one.
    const ca = undo ? deps.ca.stored() : await deps.ca.ensure();
    const linux = platform === 'linux' ? await linuxStore(deps.probe.exists) : null;
    const sha1 = recorded?.details.sha1;
    return trustPlan(undo, {
      listed: undo && sha1 !== undefined && (await userStoreLists(platform, deps.home, sha1, deps.command)),
      platform,
      home: deps.home,
      dataDir: deps.dataDir,
      ca,
      store: linux,
      ...(await nssNow(undo)),
      files: await snapshot(trustPaths(platform)),
      recorded,
      command: deps.command,
    });
  }

  async function planPorts(undo: boolean): Promise<ChangePlan> {
    const files = platform === 'linux' ? await snapshot([sysctlDropIn(), PORT_START]) : new Map();
    const recorded = store.siteSystemChanges.get('lowPorts');
    return (
      portsPlan(undo, platform, { files, recorded }) ?? {
        kind: 'lowPorts',
        undo,
        mechanism: null,
        steps: [],
        targets: [],
        details: {},
        verify: () => true,
      }
    );
  }

  async function plan(kind: SystemChangeKind, undo: boolean): Promise<ChangePlan> {
    if (kind === 'caTrust') return planTrust(undo);
    if (kind === 'lowPorts') return planPorts(undo);
    const recorded = store.siteSystemChanges.get('testNames');
    const paths = [
      ...namesPaths(platform),
      ...(recorded?.steps.flatMap((step) => ('path' in step ? [step.path] : [])) ?? []),
    ];
    let planned: ChangePlan;
    try {
      planned = planTestNames(undo, {
        platform,
        dnsPort: store.settings.get()['sites.dnsPort'],
        mechanism: await mechanismNow(),
        mainNames: testNames().main,
        files: await snapshot(paths),
        recorded,
      });
    } catch (error) {
      if (error instanceof SystemChangeError)
        throw suiteError(
          'INVALID_INPUT',
          'The hosts file’s block was edited by hand. Fix or remove it, then try again.',
          {
            data: { reason: error.problem },
          },
        );
      throw error;
    }
    // A preview shows every byte it writes: a file too large for one is never written in part.
    const tooLarge = planned.steps.some(
      (step) => 'content' in step && Buffer.byteLength(step.content) > MAX_SYSTEM_FILE_BYTES,
    );
    if (tooLarge)
      throw suiteError('INVALID_INPUT', 'The hosts file is too large to edit here (over 64 KiB).', {
        data: { reason: 'tooLarge' },
      });
    return planned;
  }

  /** Whether the admin steps must be run by the user: Linux without pkexec. */
  async function manual(planned: ChangePlan): Promise<boolean> {
    return platform === 'linux' && planned.steps.some((step) => step.admin) && !(await deps.probe.pkexec());
  }

  async function trustChangeOf(problem: SystemProblem | null): Promise<SystemChange> {
    const recorded = store.siteSystemChanges.get('caTrust');
    const manualHere = platform === 'linux' && !(await deps.probe.pkexec());
    const base = { kind: 'caTrust' as const, available: true, mechanism: trustMechanism(platform) };
    const nss = (count: number) => (platform === 'linux' ? { nss: Math.min(count, 64) } : {});
    if (recorded === null) {
      const unsupported = platform === 'linux' && (await linuxStore(deps.probe.exists)) === null;
      const weak = !unsupported && (await deps.secretsWeak());
      return {
        ...base,
        state: 'off',
        appliedAt: null,
        problem: problem ?? (unsupported ? 'unsupportedDistro' : weak ? 'weakSecretBackend' : null),
        detail: manualHere ? { manual: true } : {},
      };
    }
    const fingerprint = recorded.details.fingerprint;
    // The CA it trusted is gone or replaced, or (Linux) the anchor isn't what was written: drifted.
    const anchors = platform === 'linux' ? await snapshot(trustPaths(platform)).catch(() => null) : new Map();
    const drifted =
      deps.ca.stored()?.fingerprint !== fingerprint || anchors === null || trustDrifted(recorded, anchors);
    return {
      ...base,
      mechanism: recorded.mechanism,
      state: drifted ? 'drifted' : 'on',
      appliedAt: recorded.appliedAt,
      problem,
      detail: {
        ...(manualHere ? { manual: true } : {}),
        ...(fingerprint === undefined ? {} : { fingerprint }),
        ...nss(recorded.details.nss?.length ?? 0),
      },
    };
  }

  async function portsChangeOf(problem: SystemProblem | null): Promise<SystemChange> {
    if (platform !== 'linux') {
      const settings = store.settings.get();
      const on = settings['sites.routerPort'] === 80 && settings['sites.httpsPort'] === 443;
      return {
        kind: 'lowPorts',
        available: false,
        state: on ? 'on' : 'off',
        mechanism: null,
        appliedAt: null,
        problem,
        detail: {},
      };
    }
    const recorded = store.siteSystemChanges.get('lowPorts');
    const detail = (await deps.probe.pkexec()) ? {} : { manual: true };
    if (recorded === null)
      return {
        kind: 'lowPorts',
        available: true,
        state: 'off',
        mechanism: 'sysctl',
        appliedAt: null,
        problem,
        detail,
      };
    const files = await snapshot([sysctlDropIn()]).catch(() => null);
    return {
      kind: 'lowPorts',
      available: true,
      state: files === null || portsDrifted(recorded, files) ? 'drifted' : 'on',
      mechanism: recorded.mechanism,
      appliedAt: recorded.appliedAt,
      problem,
      detail,
    };
  }

  async function changeOf(
    kind: SystemChangeKind,
    problem: SystemProblem | null = null,
  ): Promise<SystemChange> {
    if (kind === 'caTrust') return trustChangeOf(problem);
    if (kind === 'lowPorts') return portsChangeOf(problem);
    const recorded = store.siteSystemChanges.get('testNames');
    const manualHere = platform === 'linux' && !(await deps.probe.pkexec());
    const detail = manualHere ? { manual: true } : {};
    if (recorded === null)
      return {
        kind,
        available: true,
        state: 'off',
        mechanism: await mechanismNow(),
        appliedAt: null,
        problem,
        detail,
      };
    const recordedPaths = recorded.steps.flatMap((step) => ('path' in step ? [step.path] : []));
    // A file it can't read now can't be shown to hold what was written: drifted.
    const files = await snapshot([...recordedPaths, ...namesPaths(platform)]).catch(() => null);
    const names = recorded.mechanism === 'hostsBlock' ? (recorded.details.names ?? []) : testNames().all;
    return {
      kind,
      available: true,
      state: files === null || namesDrifted(recorded, files, platform) ? 'drifted' : 'on',
      mechanism: recorded.mechanism,
      appliedAt: recorded.appliedAt,
      problem,
      detail: { ...detail, names: names.slice(0, 1000) },
    };
  }

  /**
   * Writes or deletes the record once the result read back right, and follows it: the responder, the CA (Undo of its
   * trust destroys its key), and the router's ports. `changed` comes last, so the router re-reads all of it at once.
   * Returns a problem the follow-up met (ports another program holds).
   */
  async function record(planned: ChangePlan, after: Files): Promise<SystemProblem | null> {
    const mechanism = planned.mechanism;
    if (mechanism === null) throw new Error('A settings-only change has no record');
    if (planned.undo) {
      store.siteSystemChanges.remove(planned.kind);
      if (RESOLVERS.includes(mechanism)) await deps.responder.stop();
      if (planned.kind === 'caTrust') await deps.ca.destroy();
    } else {
      const steps: RecordedSystemStep[] = planned.steps.map((step) =>
        step.action === 'writeFile' || step.action === 'replaceFile'
          ? { ...step, sha256: sha256(after.get(step.path) ?? step.content) }
          : step,
      );
      const row: SystemChangeRow = {
        kind: planned.kind,
        mechanism,
        steps,
        details: planned.details,
        appliedAt: deps.now().toISOString(),
      };
      store.siteSystemChanges.put(row);
      if (RESOLVERS.includes(mechanism)) await deps.responder.start(responderPort(row));
    }
    const problem = planned.kind === 'lowPorts' ? await setLowPorts(!planned.undo, ports) : null;
    deps.changed(planned.kind);
    return problem;
  }

  /** Runs a change's steps: the admin ones behind one OS prompt, then the user's own. */
  async function run(planned: ChangePlan, prompt: string): Promise<ElevationOutcome> {
    const admin = planned.steps.filter((step) => step.admin);
    const user = planned.steps.filter((step) => !step.admin);
    let outcome: ElevationOutcome = 'done';
    try {
      if (admin.length > 0) outcome = await deps.elevate(admin, prompt);
      if (outcome === 'done' && user.length > 0) outcome = await deps.runUser(user);
    } catch (error) {
      outcome =
        error instanceof SystemChangeError && error.problem === 'changedOutside'
          ? 'changedOutside'
          : 'failed';
    }
    return outcome;
  }

  /** The provision rung (confirm on local, Q14), bound to the preview's hash. */
  function approve(
    planned: ChangePlan,
    hash: string,
    origin: OriginPort,
    signal: AbortSignal | undefined,
  ): Promise<unknown> {
    const prompt = planned.steps.some((step) => step.admin) ? ', one administrator prompt' : '';
    return deps.approve(
      {
        applet: 'sites',
        riskClass: 'provision',
        target: planned.kind,
        context: { tag: 'local', name: brand.name },
        previewHash: hash,
        summary: `${planned.undo ? 'Undo' : 'Turn on'} ${LABELS[planned.kind]}: ${planned.steps.length} step(s)${prompt}`,
        atLeast: 'confirm',
      },
      origin,
      signal,
    );
  }

  /**
   * After a Turn on that stopped part way (a later step failed, or the read-back did): what reads back as written is
   * recorded, so the row shows it with the problem and Undo removes it, rather than a system change no one can see
   * (security review of #348, B3). Nothing is recorded when nothing was written.
   */
  async function recordPart(planned: ChangePlan): Promise<void> {
    if (planned.undo) return;
    const after = await snapshot(planned.targets).catch(() => null);
    if (after === null) return;
    const wrote = planned.steps.filter(
      (step) =>
        step.admin &&
        (step.action === 'writeFile' || step.action === 'replaceFile') &&
        after.get(step.path) === step.content,
    );
    if (wrote.length === 0) return;
    const details = (await planned.readBack?.()) ?? planned.details;
    await record({ ...planned, steps: wrote, details }, after);
  }

  async function change(
    kind: SystemChangeKind,
    undo: boolean,
    hash: string,
    origin: OriginPort,
    signal: AbortSignal | undefined,
  ): Promise<SystemChange> {
    const planned = await plan(kind, undo);
    if (previewHash(planned) !== hash) throw previewRequired(kind);
    // Ports off Linux: no system change, so no prompt; only the router's two settings, once both ports are free.
    if (planned.mechanism === null) {
      const problem = await setLowPorts(!undo, ports);
      if (problem === null) deps.changed(kind);
      return changeOf(kind, problem);
    }
    if (await manual(planned)) {
      const current = await changeOf(kind, 'noElevation');
      return { ...current, detail: { ...current.detail, manual: true } };
    }
    await approve(planned, hash, origin, signal);
    const outcome = await run(
      planned,
      `${brand.name} needs administrator rights to ${undo ? 'undo' : 'turn on'} ${LABELS[kind]}.`,
    );
    if (outcome === 'done') {
      const after = await snapshot(planned.targets);
      if (await planned.verify(after)) return changeOf(kind, await record(planned, after));
    }
    await recordPart(planned);
    return changeOf(kind, outcome === 'done' ? 'elevationFailed' : PROBLEMS[outcome]);
  }

  function remember(hash: string, planned: ChangePlan): void {
    const now = Date.now();
    for (const [key, { at }] of previews) if (now - at > PREVIEW_TTL_MS) previews.delete(key);
    previews.set(hash, { plan: planned, at: now });
    while (previews.size > MAX_PREVIEWS) previews.delete(previews.keys().next().value as string);
  }

  return {
    list: () => Promise.all(SYSTEM_CHANGE_KINDS.map((kind) => changeOf(kind))),

    async preview(kind, undo) {
      const planned = await plan(kind, undo);
      const hash = previewHash(planned);
      remember(hash, planned);
      const byHand = await manual(planned);
      const admin = planned.steps.filter((step) => step.admin);
      return {
        previewHash: hash,
        kind,
        undo,
        mechanism: planned.mechanism,
        steps: planned.steps,
        manual: byHand,
        script: byHand ? renderScript(admin, platform, systemPaths(platform)) : null,
      };
    },

    apply: (kind, hash, origin, signal) => change(kind, false, hash, origin, signal),
    undo: (kind, hash, origin, signal) => change(kind, true, hash, origin, signal),

    async check(kind, hash, origin, signal) {
      const shown = previews.get(hash)?.plan;
      if (shown === undefined || shown.kind !== kind || shown.mechanism === null) throw previewRequired(kind);
      // Only a change the user runs by hand is checked; any other goes through apply or undo and their approval
      // (security review of #348, B1).
      if (!(await manual(shown)))
        throw suiteError(
          'INVALID_INPUT',
          'Only a change you run yourself is checked: turn it on or undo it instead',
          {
            data: { reason: 'notManual' },
          },
        );
      const after = await snapshot(shown.targets);
      if (!adminDone(shown, after)) return changeOf(kind);
      // The user ran the admin part; the user's own steps (NSS databases) are {brand}'s to run, once approved.
      const user = shown.steps.filter((step) => !step.admin);
      if (user.length > 0) {
        await approve(shown, hash, origin, signal);
        const outcome = await deps.runUser(user);
        if (outcome !== 'done') {
          await recordPart(shown);
          return changeOf(kind, PROBLEMS[outcome]);
        }
      }
      if (!(await shown.verify(after))) return changeOf(kind);
      const problem = await record(shown, after);
      previews.delete(hash);
      return changeOf(kind, problem);
    },

    async start() {
      const recorded = store.siteSystemChanges.get('testNames');
      if (recorded !== null && RESOLVERS.includes(recorded.mechanism))
        await deps.responder.start(responderPort(recorded));
    },

    close: () => deps.responder.stop(),
  };
}

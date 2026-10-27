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
import { renderScript, SystemChangeError, type ElevationOutcome } from './elevate';
import { isHostsName } from './hosts';
import { namesDrifted, namesMechanism, namesPaths, planTestNames, type NamesMechanism } from './names';

// The system-change engine (sites Phase 3 plan §3.2.1). A preview shows the exact steps and their hash. Apply and
// Undo plan again from what is on disk now, refuse a hash that differs (PREVIEW_REQUIRED), ask the provision rung
// (confirm on local, Q14), then run the admin steps behind one OS prompt. Nothing is recorded until the result reads
// back right without admin. Undo works from the record. Where {brand} can't ask for admin (Linux without pkexec), the
// preview carries the script for the user to run, and Check records the preview they ran. WP 13.16c plans `.test`
// names; the CA's trust and ports 80 and 443 arrive with WP 13.16d.

export type Files = ReadonlyMap<string, string | null>;

/** One planned change: its steps, the files to read back, and whether they read back right. */
export interface ChangePlan {
  kind: SystemChangeKind;
  undo: boolean;
  mechanism: SystemMechanism;
  steps: SystemStep[];
  targets: string[];
  details: SystemChangeDetails;
  verify(files: Files): boolean;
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
  };
  /** Runs the admin steps behind one OS prompt. */
  elevate(steps: readonly SystemStep[], prompt: string): Promise<ElevationOutcome>;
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
  /** After the user ran a preview's script themselves: records it if it reads back right. */
  check(kind: SystemChangeKind, hash: string): Promise<SystemChange>;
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

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

const previewRequired = (kind: SystemChangeKind) =>
  suiteError('PREVIEW_REQUIRED', 'The change differs from the preview. Review it again.', {
    data: { riskClass: 'provision', target: kind, reason: 'mismatch' },
  });

const notYet = () =>
  suiteError(
    'UNSUPPORTED',
    'The local CA’s trust and ports 80 and 443 arrive with a later update (WP 13.16d)',
  );

export function systemService(deps: SystemServiceDeps): SystemService {
  const { store, platform } = deps;
  /** The previews shown lately, by hash, so Check records the one the user ran. */
  const previews = new Map<string, { plan: ChangePlan; at: number }>();

  /** The files as they are now. A file that exists but can't be read stops the plan: it is never taken as missing. */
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

  async function plan(kind: SystemChangeKind, undo: boolean): Promise<ChangePlan> {
    if (kind !== 'testNames') throw notYet();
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

  async function changeOf(
    kind: SystemChangeKind,
    problem: SystemProblem | null = null,
  ): Promise<SystemChange> {
    if (kind !== 'testNames')
      return {
        kind,
        available: false,
        state: 'off',
        mechanism: null,
        appliedAt: null,
        problem: null,
        detail: {},
      };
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

  /** Writes or deletes the record once the result read back right, and follows it with the responder. */
  async function record(planned: ChangePlan, after: Files): Promise<void> {
    if (planned.undo) {
      store.siteSystemChanges.remove(planned.kind);
      if (RESOLVERS.includes(planned.mechanism)) await deps.responder.stop();
    } else {
      const steps: RecordedSystemStep[] = planned.steps.map((step) =>
        step.action === 'writeFile' || step.action === 'replaceFile'
          ? { ...step, sha256: sha256(after.get(step.path) ?? step.content) }
          : step,
      );
      const row: SystemChangeRow = {
        kind: planned.kind,
        mechanism: planned.mechanism,
        steps,
        details: planned.details,
        appliedAt: deps.now().toISOString(),
      };
      store.siteSystemChanges.put(row);
      if (RESOLVERS.includes(planned.mechanism))
        await deps.responder.start(store.settings.get()['sites.dnsPort']);
    }
    deps.changed(planned.kind);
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
    if (await manual(planned)) {
      const current = await changeOf(kind, 'noElevation');
      return { ...current, detail: { ...current.detail, manual: true } };
    }
    await deps.approve(
      {
        applet: 'sites',
        riskClass: 'provision',
        target: kind,
        context: { tag: 'local', name: brand.name },
        previewHash: hash,
        summary: `${undo ? 'Undo' : 'Turn on'} ${LABELS[kind]}: ${planned.steps.length} step(s), one administrator prompt`,
        atLeast: 'confirm',
      },
      origin,
      signal,
    );
    let outcome: ElevationOutcome;
    try {
      outcome = await deps.elevate(
        planned.steps,
        `${brand.name} needs administrator rights to ${undo ? 'undo' : 'turn on'} ${LABELS[kind]}.`,
      );
    } catch (error) {
      outcome =
        error instanceof SystemChangeError && error.problem === 'changedOutside'
          ? 'changedOutside'
          : 'failed';
    }
    if (outcome !== 'done') return changeOf(kind, PROBLEMS[outcome]);
    const after = await snapshot(planned.targets);
    if (!planned.verify(after)) return changeOf(kind, 'elevationFailed');
    await record(planned, after);
    return changeOf(kind);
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
        script: byHand ? renderScript(admin, platform, namesPaths(platform)) : null,
      };
    },

    apply: (kind, hash, origin, signal) => change(kind, false, hash, origin, signal),
    undo: (kind, hash, origin, signal) => change(kind, true, hash, origin, signal),

    async check(kind, hash) {
      const shown = previews.get(hash)?.plan;
      if (shown === undefined || shown.kind !== kind) throw previewRequired(kind);
      const after = await snapshot(shown.targets);
      if (!shown.verify(after)) return changeOf(kind);
      await record(shown, after);
      previews.delete(hash);
      return changeOf(kind);
    },

    async start() {
      const recorded = store.siteSystemChanges.get('testNames');
      if (recorded !== null && RESOLVERS.includes(recorded.mechanism))
        await deps.responder.start(store.settings.get()['sites.dnsPort']);
    },

    close: () => deps.responder.stop(),
  };
}

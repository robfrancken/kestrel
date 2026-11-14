import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';

import { suiteError } from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { savedGrantsOf } from '#core/files';
import { readTextNoFollow } from '#core/files/read';
import { readProjectFile } from '#core/projects/file';
import { isFolder } from '#core/projects/service';
import { runtimeInternals } from '#core/runtime/internals';
import { engineDialect } from '#core/runtime/safety';
import { summaries } from '#core/runtime/table/statements';
import type { CoreServices } from '#core/services';
import { snapshotsApi } from '#core/snapshots/api';
import { snapshotsOf } from '#core/snapshots/service';
import { detectSite } from '../detect';
import type { SitesService } from '../service';
import { databaseSql } from './database';
import { gitBinary, gitQueries } from './git';
import type { PlanDeps } from './plan';
import { seededDigest, seededStore } from './seeded';
import { runEngine, takeSeeded } from './snapshots';
import type { StepDeps } from './steps';

// Local sites design §9: what plans read and what runs use, from the core's services. Plans read only (the folder,
// the project file, git, the gate's answer, the ladder's rung, the snapshot engine's plans); runs act (git, the egress
// gate, the structure service, the snapshot engine, the supervisor, the store).

const MAX_TEXT_BYTES = 1024 * 1024;

export interface BranchDeps {
  /** A plan asked from `origin`: the snapshot engine's reads may ask it for a sign-in. Refs and worktrees need none. */
  plan(origin?: OriginPort, signal?: AbortSignal): PlanDeps;
  /** A run applied from `origin`: its database connection opens there. */
  steps(origin: OriginPort): StepDeps;
}

export function branchDeps(core: CoreServices, sites: SitesService): BranchDeps {
  const internals = runtimeInternals(core);
  const { store } = core;
  const platform = process.platform;
  const repositories = new Map<string, Promise<unknown>>();
  let binary: string | null = null;
  // TOOL_NOT_FOUND (gitNotFound) on first use without git, not at start-up.
  const git = () => {
    binary ??= gitBinary(platform);
    return { binary, queries: gitQueries(binary) };
  };
  const exists = (file: string) =>
    lstat(file).then(
      () => true,
      () => false,
    );
  const readText = (file: string) => readTextNoFollow(file, MAX_TEXT_BYTES);
  const seeded = seededStore(core.paths.dataDir);
  const { prepare } = snapshotsApi(core);

  return {
    plan: (origin, signal) => ({
      store,
      environments: async (projectId) => (await internals.projects.get(projectId)).environments,
      async projectFile(projectId) {
        const record = store.projects.get(projectId);
        if (!record) return null;
        const read = await readProjectFile(record.rootPath);
        return read.state === 'ok' ? read.file : record.data.lastGoodFile;
      },
      git: git().queries,
      exists,
      realpath: (file) => realpath(file).catch(() => path.resolve(file)),
      readText,
      detect: detectSite,
      php: async (record) => (await sites.context(record)).php.runtime?.binary ?? 'php',
      confirmation(connectionId, statements) {
        const engine = store.connections.get(connectionId)?.engine;
        if (engine === undefined) return null;
        return core.safety.confirmationFor({
          connectionId,
          sessionKey: 'browse',
          statements: summaries(statements, engineDialect(core.drivers, engine)),
          origin: 'structure',
        });
      },
      rung: async (context, riskClass) => (await internals.protection.effective(context)).rungs[riskClass],
      router: () => ({
        listening: sites.router.state().state === 'listening',
        port: store.settings.get()['sites.routerPort'],
      }),
      worktreesFolder: () => store.settings.get()['sites.worktreesFolder'],
      isFolder,
      isFile: (file) =>
        lstat(file).then(
          (info) => info.isFile(),
          () => false,
        ),
      snapshots: {
        async plan(action, newId) {
          if (origin === undefined)
            throw suiteError('INTERNAL', 'A branch plan reads the snapshot engine for a window');
          const asked = signal ?? new AbortController().signal;
          return (await prepare(action, { newId, made: 'user', siteId: null }, origin, asked)).plan;
        },
        list: (siteId) => snapshotsOf(core).list({ siteId }),
        seededWith: (snapshotId) => seeded.read(snapshotId),
        autoKeep: () => store.settings.get()['snapshots.autoKeep'],
      },
      seededDigest,
    }),

    steps: (origin) => ({
      git: git(),
      egress: internals.egress,
      database: databaseSql(internals, origin),
      snapshots: {
        async run(run, siteId, signal) {
          await runEngine(prepare, run, siteId, origin, signal);
          if (run.action.action === 'remove') await seeded.remove(run.action.snapshotId);
        },
        seeded: (siteId, target, siteRoot, signal) =>
          takeSeeded(
            {
              prepare,
              seeded,
              digest: seededDigest,
              kept: () => new Set(store.snapshots.list().map((row) => row.id)),
            },
            { siteId, target, siteRoot },
            origin,
            signal,
          ),
      },
      sites: {
        launch: (siteId) => sites.launch(siteId),
        stop: (siteId) => sites.stop(siteId, undefined),
        forget: (siteId) => sites.forget(siteId),
        context: (record) => sites.context(record),
        logs: sites.logs,
      },
      record: (siteId) => store.sites.get(siteId),
      setHead(siteId, head) {
        const record = store.sites.get(siteId);
        if (record?.branch) store.sites.update(siteId, { branch: { ...record.branch, head } });
      },
      setDatabase(siteId, database) {
        const record = store.sites.get(siteId);
        if (record?.branch) store.sites.update(siteId, { branch: { ...record.branch, database } });
      },
      grantDatabase: (file) => savedGrantsOf(core).grant('database', [file]),
      exclusive(repository, run) {
        const next = (repositories.get(repository) ?? Promise.resolve()).catch(() => undefined).then(run);
        repositories.set(repository, next);
        return next;
      },
      readText,
      exists,
      now: () => new Date().toISOString(),
      platform,
    }),
  };
}

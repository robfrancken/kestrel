import { randomUUID } from 'node:crypto';

import {
  DEPLOY_LOG_FOLLOWS_MAX,
  suiteError,
  type DeployLogRead,
  type DeployLogSource,
} from '@suite/contracts';

import { runtimeInternals } from '#core/runtime/internals';
import { onLifecycle } from '#core/runtime/lifecycle';
import type { CoreServices, OriginPort } from '#core/services';
import { deployBackend, type DeployBackend } from '../backend';
import { deployPath } from '../changes/templates';
import { refusal } from '../refusals';
import { withSession } from '#core/servers/remote';
import { deployEnvFile } from '../runner/layout';
import { serverOf, usableTarget, type TargetDeps } from '../targets';
import { createLogFollows } from './follow';
import { DEPLOY_ROOT_LOGS } from '#core/applets/deploy/changes/script';
import type { CheckedSource } from '#core/servers/logs/scripts';
import { checkSources, readSource, startFollow } from '#core/servers/logs/server';
import { logSources, type LogSource } from './sources';

// deploy.logs.* (deploy Phase 4 plan §3.2, DEPLOY-39): an environment's logs on one of its Servers, read and followed
// over the deploy applet's SSH sessions, never stored and never in the core's own log. Created on first use per core,
// like the deploy service; a window that goes away, and the core closing, end that window's follows.

type Environment = { projectId: string; environmentKey: string; serverId?: string | undefined };

export interface DeployLogs {
  sources(params: Environment, origin: OriginPort, signal: AbortSignal): Promise<DeployLogSource[]>;
  read(
    params: Environment & { source: string; before?: number | undefined },
    origin: OriginPort,
    signal: AbortSignal,
  ): Promise<DeployLogRead>;
  follow(
    params: Environment & { source: string },
    origin: OriginPort,
    signal: AbortSignal,
  ): Promise<{ followId: string }>;
  unfollow(followId: string, origin: OriginPort): void;
}

const services = new WeakMap<CoreServices, DeployLogs>();

export function deployLogs(core: CoreServices): DeployLogs {
  const existing = services.get(core);
  if (existing) return existing;
  const created = createDeployLogs(core, deployBackend(runtimeInternals(core).servers));
  services.set(core, created);
  return created;
}

const followLimit = () =>
  refusal('INVALID_INPUT', 'followLimit', `A window follows at most ${DEPLOY_LOG_FOLLOWS_MAX} logs at once`);

function available(source: CheckedSource<LogSource> | undefined, id: string): CheckedSource<LogSource> {
  if (source?.available !== true)
    throw refusal(
      'INVALID_INPUT',
      'sourceUnavailable',
      `The ${id} log can’t be read (${source?.reason ?? 'missing'})`,
    );
  return source;
}

function createDeployLogs(core: CoreServices, backend: DeployBackend): DeployLogs {
  const { projects, protection } = runtimeInternals(core);
  const targetDeps: TargetDeps = { store: core.store, projects, protection };
  const follows = createLogFollows({ events: core.events });
  onLifecycle(core, {
    releaseOrigin: (origin) => follows.releaseOrigin(origin),
    close: () => follows.closeAll(),
  });

  /** The environment's Server (the one asked for, else the migrate one), its sources and its app's `.env`. */
  async function resolve(params: Environment) {
    const target = await usableTarget(targetDeps, params.projectId, params.environmentKey, 'reachable');
    return {
      server: serverOf(target, params.serverId),
      sources: logSources(target),
      envFile: deployEnvFile(deployPath(target.settings.path), target.recipe.strategy),
    };
  }

  /** The source `id` names: NOT_FOUND unless it is one of the environment's. */
  function sourceOf(sources: readonly LogSource[], id: string): LogSource {
    const found = sources.find((source) => source.id === id);
    if (!found) throw suiteError('NOT_FOUND', `${id} isn’t one of this environment’s logs`);
    return found;
  }

  return {
    async sources(params, origin, signal) {
      const { server, sources } = await resolve(params);
      const checked = await withSession(
        () => backend.open(server.id, origin, signal),
        (session) => checkSources(session, { sources, rootLogs: DEPLOY_ROOT_LOGS, signal }),
      );
      return checked.map(({ id, kind, path, available: canRead, reason }) => ({
        id,
        kind,
        path,
        available: canRead,
        reason,
      }));
    },

    async read(params, origin, signal) {
      const { server, sources, envFile } = await resolve(params);
      const wanted = sourceOf(sources, params.source);
      return withSession(
        () => backend.open(server.id, origin, signal),
        async (session) => {
          const [checked] = await checkSources(session, {
            sources: [wanted],
            rootLogs: DEPLOY_ROOT_LOGS,
            signal,
          });
          const source = available(checked, wanted.id);
          return readSource(session, {
            source,
            envFile,
            rootLogs: DEPLOY_ROOT_LOGS,
            before: params.before,
            signal,
          });
        },
      );
    },

    async follow(params, origin, signal) {
      if (follows.count(origin) >= DEPLOY_LOG_FOLLOWS_MAX) throw followLimit();
      const { server, sources, envFile } = await resolve(params);
      const wanted = sourceOf(sources, params.source);
      // The follow outlives this call: its session isn't bound to the call's signal.
      const session = await backend.open(server.id, origin);
      try {
        const [checked] = await checkSources(session, {
          sources: [wanted],
          rootLogs: DEPLOY_ROOT_LOGS,
          signal,
        });
        const source = available(checked, wanted.id);
        const process = await startFollow(session, { source, envFile, rootLogs: DEPLOY_ROOT_LOGS });
        // The window may have gone while the follow started (#405's review, item 6): its follows were released already.
        if (signal.aborted) {
          process.kill();
          throw suiteError('CANCELLED', 'The window closed');
        }
        // Another follow of this window may have started while this one was checked.
        if (follows.count(origin) >= DEPLOY_LOG_FOLLOWS_MAX) {
          process.kill();
          throw followLimit();
        }
        const followId = `follow_${randomUUID()}`;
        follows.start(origin, followId, process, () => session.close());
        return { followId };
      } catch (error) {
        await session.close();
        throw error;
      }
    },

    unfollow: (followId, origin) => follows.stop(followId, origin),
  };
}

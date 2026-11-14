import { isSuiteError } from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import type { RootPrivilege } from '#core/servers/probe';
import { certificatesOf } from './certificates';
import type { CheckDeps, ServerRuntime } from './checks';
import { hardeningFindings, mergeHardening } from './hardening';
import type { HardeningApp } from './remote/hardening';
import type { AccessRead } from './seams';
import { hardeningView } from './views';

// Phase 2's reads in a check (monitor applet design §4.7, §4.8; WPs 16.12, 16.13), run with the updates check, whose
// packages they change with: the versions end of life judges, and the hardening read with the certificates nginx
// serves. Each keeps its facts in monitor.db. One that fails keeps its last facts and never fails the check, which
// would read as the Server out of reach: its code is logged, never its output.

type SecurityDeps = Pick<
  CheckDeps,
  'readEol' | 'readHardening' | 'hardeningContext' | 'logger' | 'apps' | 'now'
>;

/** The privilege root's reads run with: the login is root, or has passwordless sudo. */
const rootOf = (access: AccessRead): RootPrivilege | null =>
  access.privilege === 'root' || access.privilege === 'sudo' ? access.privilege : null;

/** The apps the per-app checks read: deploy's, with their Project environment, then those discovery found. */
async function hardeningApps(rt: ServerRuntime, deps: SecurityDeps): Promise<HardeningApp[]> {
  const deployed = await deps.apps(rt.serverId);
  const name = (path: string) => path.slice(path.lastIndexOf('/') + 1).slice(0, 64);
  const apps: HardeningApp[] = deployed.flatMap((app) =>
    app.envFile === null
      ? []
      : [
          {
            path: app.path,
            envFile: app.envFile,
            name: name(app.path),
            target: { projectId: app.projectId, environmentKey: app.environmentKey },
          },
        ],
  );
  const releases = rt.store.fact('releases')?.value;
  for (const entry of Array.isArray(releases) ? (releases as unknown[]) : []) {
    const path = (entry as { appPath?: unknown } | null)?.appPath;
    if (typeof path === 'string' && !deployed.some((app) => app.path === path))
      apps.push({ path, envFile: `${path}/.env`, name: name(path), target: null });
  }
  return apps;
}

async function guarded(
  rt: ServerRuntime,
  deps: SecurityDeps,
  signal: AbortSignal,
  read: string,
  run: () => Promise<void>,
): Promise<void> {
  try {
    await run();
  } catch (error) {
    if (signal.aborted) throw error;
    deps.logger.warn('A monitor read failed', {
      serverId: rt.serverId,
      read,
      code: isSuiteError(error) ? error.code : 'INTERNAL',
    });
  }
}

export async function readSecurity(
  rt: ServerRuntime,
  { session, access, signal }: { session: SshSession; access: AccessRead; signal: AbortSignal },
  deps: SecurityDeps,
): Promise<void> {
  await guarded(rt, deps, signal, 'endOfLife', async () => {
    rt.store.setFact('eol', await deps.readEol(session, signal), deps.now());
  });
  await guarded(rt, deps, signal, 'hardening', async () => {
    const apps = await hardeningApps(rt, deps);
    const read = await deps.readHardening(session, rootOf(access), apps, signal);
    const at = deps.now();
    const found = hardeningFindings(read, {
      login: access.login,
      apps,
      ...(await deps.hardeningContext(rt.serverId)),
    });
    rt.store.transaction(() => {
      rt.store.setFact(
        'hardening',
        mergeHardening(hardeningView(rt.store), found.findings, found.unread, at),
        at,
      );
      rt.store.setFact('certificates', certificatesOf(read, at), at);
    });
  });
}

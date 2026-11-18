import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ConnectionConfig, SecurityOperation } from '@suite/contracts';
import { afterEach } from 'vitest';

import users from '#core/handlers/users';
import { runtimeInternals } from '#core/runtime/internals';
import type { HandlerContext } from '#core/server/handlers';
import type { CoreServices, Logger } from '#core/services';
import { listPrincipals } from '#core/users/list';
import { listPrivileges } from '#core/users/privileges';
import { applySecurity, previewSecurity } from '#core/users/apply';
import type { UsersDeps } from '#core/users/methods';
import { setupQuery } from '../query/setup';
import { grantProjectFolder, windowA } from '../runtime/fakes';

// A FakeDriver connection for the users tests (WP 5.11 plan, PR 4). The fake signs its sessions in as the
// connection's user (alice), who has a login role of her own beside the fake server's `postgres` superuser.

const signal = (): AbortSignal => new AbortController().signal;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A logger that keeps every line it was given, fields included. */
export function recordingLogger(): Logger & { lines: unknown[] } {
  const lines: unknown[] = [];
  const keep =
    (level: string) =>
    (message: string, fields?: Record<string, unknown>): void => {
      lines.push({ level, message, fields });
    };
  return { lines, error: keep('error'), warn: keep('warn'), info: keep('info'), debug: keep('debug') };
}

export const createRole = (name: string, password?: string): SecurityOperation => ({
  kind: 'createPrincipal',
  principal: {
    name,
    kind: password === undefined ? 'role' : 'user',
    canLogin: password !== undefined,
    attributes: {},
    ...(password === undefined ? {} : { password }),
  },
});

export async function setupUsers(options: Parameters<typeof setupQuery>[0] = {}) {
  const t = await setupQuery(options);
  const internals = runtimeInternals(t.runtime);
  const logger = recordingLogger();
  const deps: UsersDeps = {
    safety: t.runtime.safety,
    store: t.store,
    logger,
    events: t.events,
    connections: internals.connections,
    protection: internals.protection,
  };
  /** The services a handler gets: the runtime's, with the store, events and logger the users code uses. */
  const services = { ...t.runtime, store: t.store, events: t.events, logger } as unknown as CoreServices;

  /** Changes the connection's safe mode or environment. */
  const configure = (change: Partial<Pick<ConnectionConfig, 'safeMode' | 'environment'>>): void => {
    const config = t.store.connections.get('conn-1');
    if (!config) throw new Error('expected the connection');
    t.store.connections.save({ ...config, ...change });
  };

  const consoleEntries = (origin?: string) =>
    t.events
      .of('console.entry')
      .map(
        ({ payload }) =>
          payload as {
            sql: string;
            origin: string;
            sessionKey: string;
            status: string;
            error: string | null;
          },
      )
      .filter((entry) => origin === undefined || entry.origin === origin);

  /** A role on the fake server, made behind the app's back. */
  const addRole = (name: string, kind: 'role' | 'user' = 'role'): void => {
    t.fake.server.principals.set(name, {
      name,
      kind,
      canLogin: kind === 'user',
      attributes: {},
      memberOf: [],
      hasPassword: false,
      config: new Map(),
    });
  };

  /**
   * A Project whose local and production environments link the connection; production is protected. Returns the
   * Project's timeline.
   */
  const linkedProject = async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'suite-users-'));
    dirs.push(root);
    grantProjectFolder(t.store, root);
    const project = await internals.projects.create({ rootPath: root, name: 'shop' });
    await internals.projects.update(project.id, {
      environments: [
        { key: 'local', name: 'Local', tag: 'local' },
        { key: 'production', name: 'Production', tag: 'production' },
      ],
    });
    for (const environmentKey of ['local', 'production'])
      await internals.projects.link({
        projectId: project.id,
        environmentKey,
        applet: 'database',
        kind: 'connection',
        targetId: 'conn-1',
      });
    return () => internals.timeline.list(project.id, {}, null, 100).events;
  };

  const connectionId = 'conn-1';
  const list = () => listPrincipals(deps, { connectionId }, signal());
  const privileges = (scope: Omit<Parameters<typeof listPrivileges>[1], 'connectionId'> = {}) =>
    listPrivileges(deps, { connectionId, ...scope }, signal());
  const preview = (operations: SecurityOperation[]) =>
    previewSecurity(deps, { connectionId, operations }, signal());
  const apply = (operations: SecurityOperation[], confirmationToken?: string) =>
    applySecurity(
      deps,
      { connectionId, operations, ...(confirmationToken === undefined ? {} : { confirmationToken }) },
      signal(),
    );
  /** Applies through the handler, as the RPC does: the timeline is recorded there. */
  const handlerApply = (operations: SecurityOperation[], confirmationToken?: string) => {
    const ctx = { signal: signal(), origin: windowA, services } satisfies HandlerContext;
    return users['users.apply']?.(
      { connectionId, operations, ...(confirmationToken === undefined ? {} : { confirmationToken }) },
      ctx,
    );
  };

  return {
    ...t,
    internals,
    deps,
    services,
    logger,
    configure,
    addRole,
    linkedProject,
    consoleEntries,
    list,
    privileges,
    preview,
    apply,
    handlerApply,
  };
}

export type UsersSetup = Awaited<ReturnType<typeof setupUsers>>;

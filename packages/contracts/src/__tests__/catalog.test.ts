import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';

import {
  CORE_EVENTS,
  CORE_METHODS,
  MAIN_METHODS,
  type BroadcastEvent,
  type ConnectionInfo,
  type CoreMethods,
  type EventPayload,
  type SessionState,
  type SettingKey,
  type Settings,
} from '../index';

// Spec 02 §5, copied from its tables: a method or event added to, or missing from, the catalog fails here.
const SPEC_METHODS = [
  'app.info',
  'app.diagnostics',
  'drivers.list',
  'settings.get',
  'settings.set',
  'settings.reset',
  'connections.list',
  'connections.get',
  'connections.save',
  'connections.delete',
  'connections.duplicate',
  'connections.move',
  'connections.parseUrl',
  'connections.exportFile',
  'connections.importFile',
  'connections.test',
  'connections.open',
  'connections.close',
  'connections.state',
  'connections.external.detect',
  'connections.external.read',
  'connections.external.import',
  'groups.save',
  'groups.delete',
  'groups.reorder',
  'ssh.configHosts',
  'knownHosts.list',
  'knownHosts.remove',
  'prompts.respond',
  'schema.databases',
  'schema.schemas',
  'schema.objects',
  'schema.table',
  'schema.ddl',
  'schema.search',
  'schema.completion',
  'schema.types',
  'schema.refresh',
  'sessions.configure',
  'sessions.state',
  'sessions.close',
  'query.run',
  'query.cancel',
  'results.info',
  'results.rows',
  'results.cell',
  'results.view',
  'results.copy',
  'results.saveCell',
  'results.close',
  'table.page',
  'table.count',
  'table.sql',
  'table.key',
  'edits.preview',
  'edits.commit',
  'structure.preview',
  'structure.apply',
  'safety.classify',
  'safety.level',
  'history.search',
  'history.delete',
  'history.clear',
  'savedQueries.list',
  'savedQueries.save',
  'savedQueries.delete',
  'savedQueries.saveFolder',
  'savedQueries.deleteFolder',
  'savedQueries.move',
  'workspace.load',
  'workspace.save',
  'workspace.listWindows',
  'workspace.deleteWindow',
  'drafts.get',
  'drafts.save',
  'drafts.delete',
  'uiState.get',
  'uiState.set',
  'transfer.export',
  'transfer.csvPreview',
  'transfer.importCsv',
  'transfer.runSqlFile',
  'transfer.tools',
  'transfer.backup',
  'transfer.restore',
  'jobs.list',
  'jobs.cancel',
  // Suite integration design §4.1–§4.2
  'projects.list',
  'projects.get',
  'projects.detect',
  'projects.create',
  'projects.update',
  'projects.remove',
  'projects.writeFile',
  'projects.link',
  'projects.unlink',
  'projects.resolve',
  'servers.list',
  'servers.get',
  'servers.create',
  'servers.update',
  'servers.remove',
  'servers.test',
  // Theming design §5
  'themes.list',
  'themes.get',
  'themes.import',
  'themes.save',
  'themes.remove',
  'themes.reveal',
  // Run-code design §5 and §10
  'code.scratchpads.list',
  'code.scratchpads.get',
  'code.scratchpads.create',
  'code.scratchpads.update',
  'code.scratchpads.remove',
  'code.scratchpads.saveToRepository',
  'code.scratchpads.writeShared',
  'code.environments.list',
  'code.environments.save',
  'code.run',
  'code.cancel',
  'code.detect',
  'code.classNames',
];

const BROADCAST = [
  'settings.changed',
  'connection.state',
  'session.state',
  'schema.invalidated',
  'console.entry',
  'projects.changed',
  'servers.changed',
  'themes.changed',
];
const ORIGIN_ROUTED = [
  'prompt.request',
  'prompt.cancelled',
  'query.statementStarted',
  'query.resultOpened',
  'query.resultProgress',
  'query.statementFinished',
  'query.runFinished',
  'job.progress',
  'job.finished',
  'code.run.event',
  'code.run.finished',
];

describe('RPC catalog (spec 02 §5)', () => {
  it('has exactly the methods in the spec', () => {
    expect(Object.keys(CORE_METHODS).sort()).toEqual([...SPEC_METHODS].sort());
    expect(Object.keys(CORE_METHODS)).toHaveLength(122);
  });

  it('has exactly the events in the spec, with their routing', () => {
    const routing = Object.fromEntries(
      Object.entries(CORE_EVENTS).map(([name, spec]) => [name, spec.routing]),
    );
    expect(routing).toEqual({
      ...Object.fromEntries(BROADCAST.map((name) => [name, 'broadcast'])),
      ...Object.fromEntries(ORIGIN_ROUTED.map((name) => [name, 'origin'])),
    });
  });

  it('has the main-process methods', () => {
    expect(Object.keys(MAIN_METHODS).sort()).toEqual([
      'main.secrets.decrypt',
      'main.secrets.encrypt',
      'main.secrets.status',
    ]);
  });

  it('gives every method zod schemas and an owning work package', () => {
    for (const [name, spec] of Object.entries({ ...CORE_METHODS, ...MAIN_METHODS })) {
      expect(spec.params, name).toBeInstanceOf(z.ZodType);
      expect(spec.result, name).toBeInstanceOf(z.ZodType);
      expect(spec.impl, name).toMatch(/^\d+\.\d+$/);
    }
  });

  it('takes nothing for parameterless methods and returns null for void ones', () => {
    expect(CORE_METHODS['app.info'].params.safeParse(undefined).success).toBe(true);
    expect(CORE_METHODS['connections.delete'].result.safeParse(null).success).toBe(true);
    expect(CORE_METHODS['connections.delete'].params.safeParse({}).success).toBe(false);
  });

  it('saves themes without overwriting by default and removes only custom themes', () => {
    const save = CORE_METHODS['themes.save'].params;
    const theme = { version: 1, name: 'Midnight', kind: 'dark' };
    expect(save.parse({ theme, fileName: 'Midnight' })).toMatchObject({ overwrite: false });
    expect(save.safeParse({ theme, fileName: '' }).success).toBe(false);
    const remove = CORE_METHODS['themes.remove'].params;
    expect(remove.safeParse({ id: 'custom:Midnight' }).success).toBe(true);
    expect(remove.safeParse({ id: 'nord' }).success).toBe(false);
    expect(remove.safeParse({ id: 'light' }).success).toBe(false); // a retired id is a built-in too
    expect(remove.safeParse({ id: 'custom:../settings' }).success).toBe(false);
    expect(CORE_METHODS['themes.get'].params.safeParse({ id: 'custom:a/b' }).success).toBe(false);
    expect(CORE_METHODS['themes.get'].params.parse({ id: 'dark' })).toEqual({ id: 'graphite' });
  });

  it('caps row windows as the spec says', () => {
    const rows = CORE_METHODS['results.rows'].params;
    expect(rows.safeParse({ resultId: 'r', offset: 0, limit: 5000 }).success).toBe(true);
    expect(rows.safeParse({ resultId: 'r', offset: 0, limit: 5001 }).success).toBe(false);
    const page = CORE_METHODS['table.page'].params;
    const ref = { connectionId: 'c', database: null, schema: 'public', name: 'orders', kind: 'table' };
    expect(page.safeParse({ ref, filters: null, sort: [], offset: 0, limit: 100_001 }).success).toBe(false);
  });
});

// Checked by `pnpm typecheck`: the types the catalog derives for clients and handlers.
describe('derived catalog types', () => {
  it('match the spec', () => {
    expectTypeOf<CoreMethods['connections.open']['params']>().toEqualTypeOf<{ id: string }>();
    expectTypeOf<CoreMethods['connections.open']['result']>().toEqualTypeOf<ConnectionInfo>();
    expectTypeOf<CoreMethods['app.info']['params']>().toEqualTypeOf<undefined>();
    expectTypeOf<CoreMethods['connections.delete']['result']>().toEqualTypeOf<null>();
    expectTypeOf<EventPayload<'session.state'>>().toEqualTypeOf<SessionState>();
    expectTypeOf<BroadcastEvent>().toEqualTypeOf<
      | 'settings.changed'
      | 'connection.state'
      | 'session.state'
      | 'schema.invalidated'
      | 'console.entry'
      | 'projects.changed'
      | 'servers.changed'
      | 'themes.changed'
    >();
    expectTypeOf<SettingKey>().toEqualTypeOf<keyof Settings>();
  });
});

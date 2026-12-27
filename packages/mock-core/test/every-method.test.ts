import { CORE_METHODS, type CoreMethodName, type ObjectRef } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { MOCK_DIFF_ID, PROJECT_IDS, SAVED_SERVER_IDS } from '../src/testing';
import { ids, open, setup, until } from './helpers';

// WP 0.2 acceptance criterion 4: the mock implements every method of spec 02 §5. Each call below goes through the
// typed client with result validation on, so a result that doesn't match its schema fails here.

const called = new Set<CoreMethodName>();
let teardown: (() => void) | null = null;
afterEach(() => teardown?.());

const ref = (name: string, extra: Partial<ObjectRef> = {}): ObjectRef => ({
  connectionId: ids.prodEu,
  database: 'shop',
  schema: 'public',
  name,
  kind: 'table',
  ...extra,
});

describe('every RPC method', () => {
  it('answers with a valid result', async () => {
    const { core, close } = setup();
    teardown = close;
    const call = async <T>(method: CoreMethodName, run: () => Promise<T>): Promise<T> => {
      called.add(method);
      return run();
    };
    const tab = 'tab:t1' as const;

    // app, drivers, settings
    await call('app.info', () => core.app.info());
    await call('app.diagnostics', () => core.app.diagnostics());
    await call('drivers.list', () => core.drivers.list());
    await call('settings.get', () => core.settings.get());
    await call('settings.set', () => core.settings.set({ key: 'grid.nullText', value: '∅' }));
    await call('settings.reset', () => core.settings.reset({ keys: ['grid.nullText'] }));

    // connections, groups, ssh, known hosts
    const { connections } = await call('connections.list', () => core.connections.list());
    const draft = { ...connections[2]!, id: undefined } as never;
    await call('connections.get', () => core.connections.get({ id: ids.devMaria }));
    const saved = await call('connections.save', () =>
      core.connections.save({
        draft: { ...(draft as object), name: 'copy of dev', secrets: { dbPassword: 'pw' } } as never,
      }),
    );
    const dup = await call('connections.duplicate', () => core.connections.duplicate({ id: saved.id }));
    await call('connections.move', () =>
      core.connections.move({ items: [{ id: dup.id, groupId: null, order: 9 }] }),
    );
    await call('connections.parseUrl', () =>
      core.connections.parseUrl({ url: 'postgres://ada:pw@db.example.com:6543/app?sslmode=require' }),
    );
    await call('connections.exportFile', () =>
      core.connections.exportFile({ ids: [saved.id], filePath: '/tmp/c.json' }),
    );
    await call('connections.importFile', () => core.connections.importFile({ filePath: '/tmp/c.json' }));
    await call('connections.delete', () => core.connections.delete({ id: dup.id }));
    await call('connections.test', () => core.connections.test({ draft }));
    await call('connections.external.detect', () => core.connections.external.detect());
    const { candidates } = await call('connections.external.read', () =>
      core.connections.external.read({ source: 'tableplus', includeSecrets: false }),
    );
    await call('connections.external.import', () =>
      core.connections.external.import({
        items: [{ key: candidates[0]!.key, draft: candidates[0]!.draft }],
        groupId: null,
      }),
    );
    const group = await call('groups.save', () =>
      core.groups.save({ group: { name: 'New', parentId: null, order: 5, collapsed: false } }),
    );
    await call('groups.reorder', () =>
      core.groups.reorder({ items: [{ id: group.id, parentId: null, order: 6 }] }),
    );
    await call('groups.delete', () => core.groups.delete({ id: group.id, moveChildrenTo: null }));
    await call('ssh.configHosts', () => core.ssh.configHosts());
    // WP 5.2: the plugin manager (the default scenario has no registry, so installs and changes refuse).
    await call('plugins.index', () => core.plugins.index({ refresh: 'never' }));
    await call('plugins.installed', () => core.plugins.installed({}));
    for (const [method, run] of [
      ['plugins.install', () => core.plugins.install({ id: 'csv-files', version: '0.2.0', windowId: null })],
      ['plugins.installFile', () => core.plugins.installFile({ path: '/tmp/x.suitedriver', windowId: null })],
      ['plugins.rollback', () => core.plugins.rollback({ id: 'csv-files' })],
      ['plugins.uninstall', () => core.plugins.uninstall({ id: 'csv-files' })],
    ] as const)
      await call(method, run).catch(() => undefined);
    await call('plugins.cancelInstall', () => core.plugins.cancelInstall({ installId: 'i1' }));
    // WP 5.19: the cloud pickers.
    await call('connections.cloud.tools', () => core.connections.cloud.tools());
    await call('connections.cloud.awsProfiles', () => core.connections.cloud.awsProfiles());
    await call('connections.cloud.kubeContexts', () =>
      core.connections.cloud.kubeContexts({ kubeconfig: null }),
    );
    await call('connections.cloud.kubeNamespaces', () =>
      core.connections.cloud.kubeNamespaces({ kubeconfig: null, context: null }),
    );
    await call('connections.cloud.kubeTargets', () =>
      core.connections.cloud.kubeTargets({ kubeconfig: null, context: null, namespace: 'data' }),
    );
    const hosts = await call('knownHosts.list', () => core.knownHosts.list());
    await call('knownHosts.remove', () =>
      core.knownHosts.remove({ id: hosts.find((h) => h.source === 'suite')!.id }),
    );

    // prompts, open, state
    called.add('prompts.respond');
    called.add('connections.open');
    await open(core, ids.prodEu);
    await call('connections.state', () => core.connections.state({ id: ids.prodEu }));

    // schema
    await call('schema.databases', () => core.schema.databases({ connectionId: ids.prodEu }));
    await call('schema.schemas', () => core.schema.schemas({ connectionId: ids.prodEu, database: 'shop' }));
    await call('schema.objects', () =>
      core.schema.objects({ connectionId: ids.prodEu, database: 'shop', schema: 'public' }),
    );
    await call('schema.table', () => core.schema.table({ ref: ref('orders') }));
    await call('schema.tables', () =>
      core.schema.tables({ connectionId: ids.prodEu, database: 'shop', schema: 'public' }),
    );
    await call('schema.ddl', () => core.schema.ddl({ ref: ref('orders') }));
    await call('schema.search', () =>
      core.schema.search({ connectionId: ids.prodEu, query: 'ord', limit: 5 }),
    );
    await call('schema.completion', () =>
      core.schema.completion({ connectionId: ids.prodEu, database: 'shop', schema: 'public' }),
    );
    await call('schema.types', () => core.schema.types({ connectionId: ids.prodEu, database: 'shop' }));
    await call('schema.refresh', () => core.schema.refresh({ connectionId: ids.prodEu }));

    // sessions, safety, query, results
    await call('sessions.configure', () =>
      core.sessions.configure({
        connectionId: ids.prodEu,
        sessionKey: tab,
        database: 'shop',
        schema: 'public',
      }),
    );
    await call('sessions.state', () => core.sessions.state({ connectionId: ids.prodEu, sessionKey: tab }));
    await call('safety.classify', () =>
      core.safety.classify({ connectionId: ids.prodEu, sql: 'SELECT 1; DELETE FROM orders' }),
    );
    await call('safety.level', () => core.safety.level({ connectionId: ids.prodEu }));
    await call('safety.effectivePolicy', () => core.safety.effectivePolicy({ tag: 'production' }));
    let resultId: string | null = null;
    core.on('query.resultOpened', (e) => (resultId = e.result.resultId));
    let finished = false;
    core.on('query.runFinished', () => (finished = true));
    await call('query.run', () =>
      core.query.run({
        connectionId: ids.prodEu,
        sessionKey: tab,
        sql: 'SELECT * FROM customers LIMIT 10',
        sqlOffset: 0,
      }),
    );
    await until(() => finished);
    const id = resultId as unknown as string;
    await call('query.cancel', () => core.query.cancel({ runId: 'run-unknown' }));
    await call('results.info', () => core.results.info({ resultId: id }));
    await call('results.rows', () => core.results.rows({ resultId: id, offset: 0, limit: 5 }));
    await call('results.cell', () => core.results.cell({ resultId: id, row: 0, column: 1 }));
    const view = await call('results.view', () =>
      core.results.view({ resultId: id, sort: [{ column: 'id', direction: 'desc' }], filterText: null }),
    );
    await call('results.copy', () =>
      core.results.copy({
        resultId: id,
        ranges: [{ rowStart: 0, rowEnd: 2, colStart: 0, colEnd: 3 }],
        format: 'csv',
        includeHeaders: true,
      }),
    );
    await call('results.saveCell', () =>
      core.results.saveCell({ resultId: id, row: 0, column: 1, filePath: '/tmp/cell.txt' }),
    );
    await call('chart.data', () =>
      core.chart.data({
        resultId: view.resultId,
        chart: { type: 'bar', x: null, series: [{ column: 'id', aggregate: 'none' }] },
      }),
    );
    await call('results.close', () => core.results.close({ resultIds: [id, view.resultId] }));
    await call('sessions.close', () => core.sessions.close({ connectionId: ids.prodEu, sessionKey: tab }));

    // table, edits, structure (prod-eu confirms writes, so commits pass the preview's token)
    await call('table.page', () =>
      core.table.page({ ref: ref('customers'), filters: null, sort: [], offset: 0, limit: 50 }),
    );
    await call('table.count', () =>
      core.table.count({ ref: ref('customers'), filters: null, mode: 'exact' }),
    );
    await call('table.sql', () =>
      core.table.sql({ ref: ref('customers'), filters: null, sort: [], offset: 0, limit: 50 }),
    );
    await call('table.key', () => core.table.key({ ref: ref('customers') }));
    const changes = [{ op: 'update' as const, key: { id: 1 }, set: { full_name: 'Ada L.' } }];
    const preview = await call('edits.preview', () => core.edits.preview({ ref: ref('customers'), changes }));
    await call('edits.commit', () =>
      core.edits.commit({
        ref: ref('customers'),
        changes,
        ...(preview.confirmation ? { confirmationToken: preview.confirmation.token } : {}),
      }),
    );
    const op = {
      kind: 'alterTable' as const,
      ref: ref('customers'),
      changes: [{ kind: 'setComment' as const, comment: 'Shoppers' }],
    };
    const structure = await call('structure.preview', () =>
      core.structure.preview({ connectionId: ids.prodEu, database: 'shop', op }),
    );
    await call('structure.apply', () =>
      core.structure.apply({
        connectionId: ids.prodEu,
        database: 'shop',
        op,
        ...(structure.confirmation ? { confirmationToken: structure.confirmation.token } : {}),
      }),
    );

    // history, saved queries, workspace, drafts, uiState
    const history = await call('history.search', () => core.history.search({ limit: 10 }));
    await call('history.delete', () => core.history.delete({ ids: [history[0]!.id] }));
    await call('history.clear', () => core.history.clear({ connectionId: ids.stagingShop }));
    await call('savedQueries.list', () => core.savedQueries.list());
    const folder = await call('savedQueries.saveFolder', () =>
      core.savedQueries.saveFolder({ folder: { name: 'Mine', parentId: null, order: 3 } }),
    );
    const query = await call('savedQueries.save', () =>
      core.savedQueries.save({
        query: { name: 'q', sql: 'SELECT 1', folderId: folder.id, connectionId: null, order: 0 },
      }),
    );
    await call('savedQueries.move', () =>
      core.savedQueries.move({ items: [{ id: query.id, folderId: null, order: 1 }] }),
    );
    await call('savedQueries.delete', () => core.savedQueries.delete({ id: query.id }));
    await call('savedQueries.deleteFolder', () => core.savedQueries.deleteFolder({ id: folder.id }));
    const state = {
      windowId: 'w1',
      activeApplet: 'database',
      database: {
        activeConnectionId: ids.prodEu,
        connections: [],
        layout: {
          sidebarWidth: 260,
          rightPanel: { open: false, width: 320, view: null },
          bottomPanel: { open: false, height: 200, view: null },
        },
      },
      applets: {},
    };
    await call('workspace.save', () => core.workspace.save({ state }));
    await call('workspace.load', () => core.workspace.load({ windowId: 'w1' }));
    await call('workspace.listWindows', () => core.workspace.listWindows());
    await call('workspace.deleteWindow', () => core.workspace.deleteWindow({ windowId: 'w1' }));
    await call('drafts.save', () =>
      core.drafts.save({
        draft: {
          tabId: 't1',
          content: 'SELECT',
          cursor: 6,
          selection: null,
          updatedAt: '2026-10-02T00:00:00.000Z',
        },
      }),
    );
    await call('drafts.get', () => core.drafts.get({ tabId: 't1' }));
    await call('drafts.delete', () => core.drafts.delete({ tabId: 't1' }));
    await call('uiState.set', () => core.uiState.set({ key: 'k', value: { a: 1 } }));
    await call('uiState.get', () => core.uiState.get({ key: 'k' }));

    // transfer and jobs (local.sqlite is local: no confirmations for writes that aren't destructive)
    await open(core, ids.localSqlite);
    const sqliteRef = {
      connectionId: ids.localSqlite,
      database: 'main',
      schema: null,
      name: 'orders',
      kind: 'table' as const,
    };
    const { jobId } = await call('transfer.export', () =>
      core.transfer.export({
        source: { kind: 'table', ref: sqliteRef, filters: null, sort: [] },
        format: 'csv',
        options: {},
        filePath: '/tmp/o.csv',
      }),
    );
    await call('jobs.list', () => core.jobs.list());
    await call('jobs.cancel', () => core.jobs.cancel({ jobId }));
    await call('transfer.csvPreview', () =>
      core.transfer.csvPreview({ filePath: '/tmp/in.csv', targetEngine: 'sqlite' }),
    );
    const csvOptions = {
      encoding: 'utf8' as const,
      delimiter: ',',
      quote: '"',
      header: true,
      nullText: null,
      emptyAsNull: false,
      trim: true,
      useTransaction: true,
      onError: 'abort' as const,
      batchRows: 500,
    };
    await call('transfer.importCsv', () =>
      core.transfer.importCsv({
        filePath: '/tmp/in.csv',
        target: { kind: 'existing', ref: sqliteRef },
        mapping: [{ source: 0, target: 'id' }],
        options: csvOptions,
      }),
    );
    await call('transfer.runSqlFile', () =>
      core.transfer.runSqlFile({
        connectionId: ids.localSqlite,
        database: null,
        filePath: '/tmp/s.sql',
        stopOnError: true,
      }),
    );
    await call('transfer.tools', () => core.transfer.tools({ connectionId: ids.prodEu }));
    const backupOptions = {
      format: 'plain' as const,
      schemaOnly: false,
      dataOnly: false,
      includeTables: [],
      excludeTables: [],
      noOwner: true,
      noPrivileges: true,
      singleTransaction: true,
      routines: true,
      triggers: true,
      events: false,
      extraArgs: [],
    };
    await call('transfer.backup', () =>
      core.transfer.backup({
        connectionId: ids.localSqlite,
        database: null,
        filePath: '/tmp/b.sql',
        options: backupOptions,
      }),
    );
    await call('connections.close', () => core.connections.close({ id: ids.localSqlite }));
    // A SQLite file is replaced only while the connection is closed.
    await call('transfer.restore', () =>
      core.transfer.restore({
        connectionId: ids.localSqlite,
        database: null,
        filePath: '/tmp/b.sql',
        options: { clean: false, createDatabase: false, stopOnError: true, extraArgs: [] },
      }),
    );

    const serverDraft = {
      name: 'web',
      host: 'web.example.com',
      port: 22,
      user: 'deploy',
      auth: 'agent' as const,
      keyPath: null,
      jumpHosts: [],
      environment: 'production' as const,
      color: null,
      secretPolicy: 'store' as const,
    };
    const project = await call('projects.create', () =>
      core.projects.create({ rootPath: '/Users/dev/Code/blog' }),
    );
    const linkRef = {
      projectId: project.id,
      environmentKey: 'local',
      applet: 'database',
      kind: 'connection',
      targetId: ids.localSqlite,
    };
    await call('projects.list', () => core.projects.list());
    await call('projects.get', () => core.projects.get({ projectId: project.id }));
    await call('projects.detect', () => core.projects.detect({ rootPath: '/Users/dev/Code/shop' }));
    await call('projects.update', () =>
      core.projects.update({ projectId: project.id, patch: { name: 'x' } }),
    );
    await call('projects.writeFile', () => core.projects.writeFile({ projectId: project.id }));
    await call('projects.link', () => core.projects.link(linkRef));
    await call('projects.resolve', () =>
      core.projects.resolve({ projectId: project.id, environmentKey: 'local' }),
    );
    await call('projects.unlink', () => core.projects.unlink(linkRef));
    await call('projects.remove', () => core.projects.remove({ projectId: project.id }));
    const server = await call('servers.create', () => core.servers.create({ draft: serverDraft }));
    await call('servers.list', () => core.servers.list());
    await call('servers.get', () => core.servers.get({ id: server.id }));
    await call('servers.update', () => core.servers.update({ id: server.id, draft: serverDraft }));
    await call('servers.test', () => core.servers.test({ id: server.id }));
    await call('servers.remove', () => core.servers.remove({ id: server.id }));
    await call('themes.list', () => core.themes.list());
    await call('themes.get', () => core.themes.get({ id: 'nord' }));
    await call('themes.import', () => core.themes.import({ path: '/tmp/one-light.json' }));
    await call('themes.save', () =>
      core.themes.save({ theme: { version: 1, name: 'Midnight', kind: 'dark' }, fileName: 'Midnight' }),
    );
    await call('themes.remove', () => core.themes.remove({ id: 'custom:midnight' }));
    await call('themes.reveal', () => core.themes.reveal());
    const sqlFile = '/mock/project/queries/new.sql';
    await call('sqlFiles.write', () =>
      core.sqlFiles.write({ path: sqlFile, text: 'select 1;\n', encoding: 'utf8', eol: 'lf', expect: 'new' }),
    );
    await call('sqlFiles.read', () => core.sqlFiles.read({ path: sqlFile }));
    await call('sqlFiles.stat', () => core.sqlFiles.stat({ paths: [sqlFile] }));
    await call('sqlFiles.forget', () => core.sqlFiles.forget({ keep: [sqlFile] }));
    await call('egress.ledger', () => core.egress.ledger());
    await call('egress.export', () => core.egress.export({ filePath: '/tmp/ledger.json' }));

    // explain, activity, users, diff (WP 4.1 for WPs 5.9–5.12), on prod-eu (opened above)
    const admin = { connectionId: ids.prodEu };
    await call('explain.plan', () =>
      core.explain.plan({ ...admin, sessionKey: tab, sql: 'SELECT * FROM orders' }),
    );
    await call('explain.running', () => core.explain.running({ ...admin, processId: '4102' }));
    await call('explain.export', () =>
      core.explain.export({ path: '/tmp/plan.json', format: 'json', data: '{}' }),
    );
    await call('diagram.export', () =>
      core.diagram.export({ path: '/tmp/diagram.mmd', format: 'mmd', data: 'erDiagram\n' }),
    );
    await call('chart.export', () =>
      core.chart.export({
        path: '/tmp/chart.svg',
        format: 'svg',
        data: '<svg xmlns="http://www.w3.org/2000/svg"/>',
      }),
    );
    await call('activity.list', () => core.activity.list({ ...admin, includeIdle: true }));
    await call('activity.locks', () => core.activity.locks(admin));
    await call('activity.kill', () => core.activity.kill({ ...admin, processId: '4103', mode: 'query' }));
    await call('activity.status', () => core.activity.status(admin));
    await call('activity.variables', () => core.activity.variables({ ...admin, kind: 'variables' }));
    await call('users.list', () => core.users.list(admin));
    await call('users.privileges', () => core.users.privileges({ ...admin, principal: { name: 'readers' } }));
    const grantRole = [
      { kind: 'grantRole' as const, role: { name: 'readers' }, member: { name: 'shop_app' } },
    ];
    await call('users.preview', () => core.users.preview({ ...admin, operations: grantRole }));
    await call('users.apply', () => core.users.apply({ ...admin, operations: grantRole }));
    const scope = { ...admin, database: 'shop', schema: 'public' };
    const diff = await call('diff.compare', () =>
      core.diff.compare({
        source: scope,
        target: scope,
        options: {
          ignoreWhitespace: true,
          ignoreColumnOrder: true,
          ignoreComments: false,
          ignoreOwner: true,
          ignoreGrants: true,
          ignoreTablespace: true,
          kinds: ['table', 'column'],
          renames: [],
        },
      }),
    );
    await call('diff.script', () => core.diff.script({ diffId: diff.diffId, selection: ['i1'] }));
    await call('diff.apply', () => core.diff.apply({ diffId: diff.diffId, selection: ['i1'] }));

    // snippets (WP 5.13): a written file reads back; an unknown path reads the mock's fixture
    const snippet = {
      name: 'Select all',
      prefix: 'selall',
      description: '',
      body: 'SELECT * FROM ${1:table}',
    };
    await call('snippets.writeFile', () =>
      core.snippets.writeFile({ path: '/tmp/snippets.json', snippets: [snippet] }),
    );
    await call('snippets.readFile', () => core.snippets.readFile({ path: '/tmp/snippets.json' }));
    const codeProject = await core.projects.create({ rootPath: '/Users/dev/Code/shop' });
    await core.settings.set({ key: 'shell.editorCommand', value: 'code -g {path}:{line}' });
    await call('app.openInEditor', () =>
      core.app.openInEditor({ path: 'app/Models/User.php', line: 3, projectId: codeProject.id }),
    );
    await call('timeline.list', () => core.timeline.list({ projectId: codeProject.id }));
    await call('timeline.export', () =>
      core.timeline.export({ projectId: codeProject.id, format: 'json', filePath: '/tmp/timeline.json' }),
    );
    await call('notifications.list', () => core.notifications.list());
    await call('notifications.markRead', () => core.notifications.markRead({}));
    const pad = await call('code.scratchpads.create', () =>
      core.code.scratchpads.create({
        draft: { name: 'users', code: 'return 1;', projectId: codeProject.id, environmentKey: 'local' },
      }),
    );
    await call('code.scratchpads.list', () => core.code.scratchpads.list({ projectId: codeProject.id }));
    await call('code.scratchpads.get', () => core.code.scratchpads.get({ id: pad.id }));
    await call('code.scratchpads.update', () =>
      core.code.scratchpads.update({ id: pad.id, patch: { name: 'orders' } }),
    );
    await call('code.scratchpads.saveToRepository', () =>
      core.code.scratchpads.saveToRepository({ id: pad.id }),
    );
    await call('code.scratchpads.writeShared', () =>
      core.code.scratchpads.writeShared({ projectId: codeProject.id, fileName: 'users.php', code: '' }),
    );
    await call('code.environments.list', () => core.code.environments.list({ projectId: codeProject.id }));
    await call('code.environments.save', () =>
      core.code.environments.save({
        projectId: codeProject.id,
        environmentKey: 'staging',
        settings: { target: 'local' },
      }),
    );
    // Staging code runs ask first (the safety ladder's staging execute rung is confirm).
    const offConfirm = core.on('prompt.request', (prompt) => {
      if (prompt.kind === 'confirm')
        void core.prompts.respond({
          promptId: prompt.promptId,
          response: { kind: 'confirm', confirmed: true },
        });
    });
    const { runId } = await call('code.run', () =>
      core.code.run({
        code: 'sleep(60);',
        projectId: codeProject.id,
        environmentKey: 'staging',
        rollback: false,
      }),
    );
    offConfirm();
    await call('code.cancel', () => core.code.cancel({ runId }));
    await call('code.detect', () => core.code.detect({ projectId: codeProject.id }));
    await call('code.classNames', () => core.code.classNames({ projectId: codeProject.id }));
    await call('code.runtimes', () => core.code.runtimes({}));
    // The query-lens methods (WP 8.7): a dry run of the scratchpad that writes, its Apply, its history.
    const runsDone = new Set<string>();
    const offFinished = core.on('code.run.finished', (p) => runsDone.add(p.runId));
    const dryRun = await core.code.run({
      code: "User::where('id', 1)->delete();",
      scratchpadId: pad.id,
      target: { kind: 'local', path: '/Users/dev/Code/shop' },
      level: 'dryRun',
    });
    await until(() => runsDone.has(dryRun.runId));
    const applied = await call('code.apply', () => core.code.apply({ runId: dryRun.runId }));
    await until(() => runsDone.has(applied.runId));
    offFinished();
    await call('code.lint', () => core.code.lint({ code: 'User::truncate();' }));
    await open(core, ids.localSqlite);
    await call('code.queries.inline', () =>
      core.code.queries.inline({ connectionId: ids.localSqlite, sql: 'select ?', bindings: [1] }),
    );
    const personal = { source: 'personal', scratchpadId: pad.id } as const;
    await call('code.history.list', () => core.code.history.list({ scratchpad: personal }));
    await call('code.history.get', () => core.code.history.get({ runId: dryRun.runId }));
    await call('code.history.remove', () => core.code.history.remove({ runId: dryRun.runId }));
    await call('code.history.clear', () => core.code.history.clear({ scratchpad: personal }));
    await call('code.exportMarkdown', () =>
      core.code.exportMarkdown({ path: '/tmp/run.md', markdown: '# Run' }),
    );
    await call('code.scratchpads.remove', () => core.code.scratchpads.remove({ id: pad.id }));

    // sites.* (local sites design §4.2, §9): a site of the shop Project, started, logged, branched and removed.
    const shopFolder = '/Users/dev/Code/shop';
    await call('sites.detect', () => core.sites.detect({ rootPath: shopFolder }));
    await call('sites.runtimes', () => core.sites.runtimes({ refresh: true }));
    const site = await call('sites.create', () =>
      core.sites.create({ rootPath: shopFolder, projectId: codeProject.id }),
    );
    await call('sites.list', () => core.sites.list({ projectId: codeProject.id }));
    await call('sites.get', () => core.sites.get({ siteId: site.id }));
    await call('sites.update', () =>
      core.sites.update({ siteId: site.id, patch: { processes: { schedule: { enabled: true } } } }),
    );
    await call('sites.checks', () => core.sites.checks({ siteId: site.id }));
    // The rest of Phase 2 (2.28.0): a fix task, the recipe, and services, shop's own and a generated one for blog.
    await call('sites.fixCheck', () => core.sites.fixCheck({ siteId: site.id, action: 'composerInstall' }));
    await call('sites.recipe.get', () => core.sites.recipe.get({ siteId: site.id }));
    const suggestion = await call('sites.recipe.suggest', () =>
      core.sites.recipe.suggest({ siteId: site.id }),
    );
    await call('sites.recipe.save', () =>
      core.sites.recipe.save({ siteId: site.id, section: suggestion.section }),
    );
    await call('sites.services.list', () => core.sites.services.list({ siteId: site.id }));
    await call('sites.services.start', () =>
      core.sites.services.start({ siteId: site.id, services: ['mysql'] }),
    );
    await call('sites.services.logs', () => core.sites.services.logs({ siteId: site.id, service: 'mysql' }));
    await call('sites.services.stop', () => core.sites.services.stop({ siteId: site.id }));
    const blog = await core.sites.create({ rootPath: '/Users/dev/Code/blog' });
    await call('sites.services.add', () => core.sites.services.add({ siteId: blog.id, kinds: ['redis'] }));
    await core.sites.remove({ siteId: blog.id });
    await call('sites.start', () => core.sites.start({ siteId: site.id }));
    await call('sites.restart', () => core.sites.restart({ siteId: site.id, process: 'web' }));
    await call('sites.logs.follow', () => core.sites.logs.follow({ siteId: site.id, process: 'web' }));
    await call('sites.logs.read', () => core.sites.logs.read({ siteId: site.id, process: 'web' }));
    await call('sites.logs.unfollow', () => core.sites.logs.unfollow({ siteId: site.id, process: 'web' }));
    await call('sites.logs.clear', () => core.sites.logs.clear({ siteId: site.id, process: 'web' }));
    const branchesDone = new Set<string>();
    const offBranch = core.on('sites.branches.finished', (p) => branchesDone.add(p.runId));
    const plan = await call('sites.branches.plan', () =>
      core.sites.branches.plan({ kind: 'create', projectId: codeProject.id, branch: 'feature-y' }),
    );
    const branchRun = await call('sites.branches.apply', () =>
      core.sites.branches.apply({ planId: plan.planId }),
    );
    await until(() => branchesDone.has(branchRun.runId));
    await call('sites.branches.get', () =>
      core.sites.branches.get({ projectId: codeProject.id, branch: 'feature-y' }),
    );
    await call('sites.branches.refs', () => core.sites.branches.refs({ projectId: codeProject.id }));
    const second = await core.sites.branches.plan({
      kind: 'create',
      projectId: codeProject.id,
      branch: 'feature-z',
    });
    const cancelled = await core.sites.branches.apply({ planId: second.planId });
    await call('sites.branches.cancel', () => core.sites.branches.cancel({ runId: cancelled.runId }));
    offBranch();
    // Local sites Phase 3 (2.32.0): runtimes, system changes, native services, a share, parity and worktrees.
    const offProvision = core.on('prompt.request', (prompt) => {
      if (prompt.kind === 'confirm')
        void core.prompts.respond({
          promptId: prompt.promptId,
          response: { kind: 'confirm', confirmed: true },
        });
    });
    // 2.73.0: an image site, by digest; its apply asks, which the responder above confirms.
    const imagesDone = new Set<string>();
    const offImage = core.on('sites.images.finished', (p) => imagesDone.add(p.runId));
    const image = { projectId: codeProject.id, reference: 'ghcr.io/acme/app' };
    const imagePlan = await call('sites.images.plan', () =>
      core.sites.images.plan({ ...image, digest: `sha256:${'a'.repeat(64)}` }),
    );
    const imageRun = await call('sites.images.apply', () =>
      core.sites.images.apply({ planId: imagePlan.planId }),
    );
    await until(() => imagesDone.has(imageRun.runId));
    const nextImage = await core.sites.images.plan({ ...image, digest: `sha256:${'b'.repeat(64)}` });
    const toCancel = await core.sites.images.apply({ planId: nextImage.planId });
    await call('sites.images.cancel', () => core.sites.images.cancel({ runId: toCancel.runId }));
    offImage();
    await call('sites.managed.list', () => core.sites.managed.list({}));
    const installs = new Set<string>();
    const offInstall = core.on('sites.managed.progress', (p) => {
      if (p.state === 'done') installs.add(p.installId);
    });
    const cancelled2 = await call('sites.managed.install', () =>
      core.sites.managed.install({ kind: 'php', version: '8.5.8' }),
    );
    await call('sites.managed.cancel', () => core.sites.managed.cancel({ installId: cancelled2.installId }));
    const mailpit = await core.sites.managed.install({ kind: 'mailpit', version: '1.32.0' });
    await until(() => installs.has(mailpit.installId));
    const s3 = await core.sites.managed.install({ kind: 's3', version: '1.0.5' });
    await until(() => installs.has(s3.installId));
    offInstall();
    // B8 (2.76.0): a running S3 instance's buckets.
    let s3Running = false;
    const offS3 = core.on('sites.native.changed', (p) => {
      if (p.id !== 's3-1') return;
      void core.sites.native.list({}).then((list) => {
        s3Running ||= list.some((s) => s.id === 's3-1' && s.state === 'running');
      });
    });
    await core.sites.native.start({ id: 's3-1' });
    await until(() => s3Running);
    offS3();
    await call('sites.native.entities.list', () => core.sites.native.entities.list({ id: 's3-1' }));
    const s3Lines = (await core.sites.native.list({})).find((s) => s.id === 's3-1')?.env ?? [];
    await call('sites.services.copyEnv', () => core.sites.services.copyEnv({ lines: s3Lines }));
    const bucket = { id: 's3-1', kind: 'bucket', name: 'media' } as const;
    await call('sites.native.entities.create', () => core.sites.native.entities.create(bucket));
    await call('sites.native.entities.empty', () =>
      core.sites.native.entities.empty({ ...bucket, typed: 'media' }),
    );
    await call('sites.native.entities.remove', () =>
      core.sites.native.entities.remove({ ...bucket, typed: 'media' }),
    );
    await core.sites.native.stop({ id: 's3-1' });
    await call('sites.native.list', () => core.sites.native.list({}));
    await call('sites.native.start', () => core.sites.native.start({ id: 'mailpit-1' }));
    await call('sites.native.logs', () => core.sites.native.logs({ id: 'mailpit-1' }));
    await call('sites.native.stop', () => core.sites.native.stop({ id: 'mailpit-1' }));
    await call('sites.native.remove', () => core.sites.native.remove({ id: 'mailpit-1', data: false }));
    await call('sites.managed.remove', () =>
      core.sites.managed.remove({ kind: 'mailpit', version: '1.32.0' }),
    );
    await call('sites.system.list', () => core.sites.system.list({}));
    const testNames = await call('sites.system.preview', () =>
      core.sites.system.preview({ kind: 'testNames' }),
    );
    await call('sites.system.apply', () =>
      core.sites.system.apply({ kind: 'testNames', previewHash: testNames.previewHash }),
    );
    const undoPreview = await core.sites.system.preview({ kind: 'testNames', undo: true });
    await call('sites.system.undo', () =>
      core.sites.system.undo({ kind: 'testNames', previewHash: undoPreview.previewHash }),
    );
    const ports = await core.sites.system.preview({ kind: 'lowPorts' });
    await call('sites.system.check', () =>
      core.sites.system.check({ kind: 'lowPorts', previewHash: ports.previewHash }),
    );
    await call('sites.shares.tools', () => core.sites.shares.tools({}));
    await call('sites.shares.setToken', () =>
      core.sites.shares.setToken({ kind: 'ngrok', token: 'tok_mock' }),
    );
    await call('sites.shares.start', () =>
      core.sites.shares.start({
        siteId: site.id,
        kind: 'lan',
        minutes: 15,
        requireKey: true,
        address: '192.168.1.20',
      }),
    );
    await call('sites.shares.link', () => core.sites.shares.link({ siteId: site.id }));
    await call('sites.shares.stop', () => core.sites.shares.stop({ siteId: site.id }));
    await call('sites.parity', () =>
      core.sites.parity({ projectId: codeProject.id, environmentKey: 'local' }),
    );
    const [hotfix] = await call('sites.branches.worktrees', () =>
      core.sites.branches.worktrees({ projectId: codeProject.id }),
    );
    await call('sites.branches.adopt', () =>
      core.sites.branches.adopt({ projectId: codeProject.id, path: hotfix!.path }),
    );
    offProvision();
    await call('sites.stop', () => core.sites.stop({ siteId: site.id }));
    // capture.* (capture and snapshot design §8.2): the shop site's records, its mode, an export and a clear.
    await call('capture.mode.get', () => core.capture.mode.get({ siteId: site.id }));
    await call('capture.mode.set', () =>
      core.capture.mode.set({ siteId: site.id, mode: 'full', explained: true }),
    );
    const page = await call('capture.requests.list', () => core.capture.requests.list({ siteId: site.id }));
    const requestId = page.items[0]!.requestId;
    await call('capture.requests.get', () => core.capture.requests.get({ requestId }));
    await call('capture.export', () =>
      core.capture.export({ requestIds: [requestId], path: '/Users/dev/Desktop' }),
    );
    await call('capture.requests.clear', () => core.capture.requests.clear({ siteId: site.id }));
    await call('sites.remove', () => core.sites.remove({ siteId: site.id }));
    // snapshots.* (§16.2): a snapshot of local.sqlite, restored into a copy, a clone into it, then removed.
    {
      const local = { connectionId: ids.localSqlite, database: 'main' };
      const taking = await call('snapshots.plan', () => core.snapshots.plan({ action: 'create', ...local }));
      const changed = new Promise<string>((resolve) => {
        const off = core.on('snapshots.changed', ({ snapshotId, reason }) => {
          if (reason !== 'created') return;
          off();
          resolve(snapshotId);
        });
      });
      await call('snapshots.apply', () => core.snapshots.apply({ planId: taking.planId }));
      const snapshotId = await changed;
      await call('snapshots.list', () => core.snapshots.list({ connectionId: ids.localSqlite }));
      const removing = await core.snapshots.plan({ action: 'remove', snapshotId });
      await core.snapshots.apply({ planId: removing.planId });
      await call('snapshots.diff.get', () => core.snapshots.diff.get({ diffId: MOCK_DIFF_ID }));
    }
    // mcp.* (WP 5.18, 2.39.0): the bridge on, a local connection opted in with writes, a source on, then off again.
    await call('mcp.status', () => core.mcp.status());
    await call('mcp.setEnabled', () => core.mcp.setEnabled({ enabled: true }));
    await call('mcp.access.set', () =>
      core.mcp.access.set({ connectionId: ids.localSqlite, read: true, writes: true }),
    );
    await call('mcp.access.list', () => core.mcp.access.list());
    await call('mcp.sources.set', () => core.mcp.sources.set({ source: 'requests', enabled: true }));
    await call('mcp.snippets', () => core.mcp.snippets());
    await call('mcp.rotateToken', () => core.mcp.rotateToken());
    await call('mcp.activity.list', () => core.mcp.activity.list({ limit: 10 }));
    await core.mcp.setEnabled({ enabled: false });
    // ai.* (WPs 5.16 and 5.17, 2.42.0): AI on, a local provider, the local connection opted in, one answer streamed
    // and one cancelled, then the provider removed and AI off again.
    await call('ai.status', () => core.ai.status());
    await call('ai.setEnabled', () => core.ai.setEnabled({ enabled: true }));
    const provider = await call('ai.providers.save', () =>
      core.ai.providers.save({
        provider: {
          kind: 'openaiCompatible',
          name: 'Ollama',
          baseUrl: 'http://localhost:11434/v1',
          model: 'llama3.1',
        },
      }),
    );
    await call('ai.providers.setKey', () => core.ai.providers.setKey({ id: provider.id, key: 'sk-local' }));
    await call('ai.providers.setDefault', () => core.ai.providers.setDefault({ id: provider.id }));
    await call('ai.providers.test', () => core.ai.providers.test({ id: provider.id }));
    await call('ai.providers.models', () => core.ai.providers.models({ id: provider.id }));
    await call('ai.access.set', () => core.ai.access.set({ connectionId: ids.localSqlite, enabled: true }));
    await call('ai.access.list', () => core.ai.access.list());
    const aiRequest = {
      providerId: null,
      task: 'explainQuery' as const,
      prompt: '',
      connectionId: ids.localSqlite,
      database: null,
      schema: null,
      sql: 'SELECT * FROM orders',
      error: null,
      plan: null,
      rows: null,
    };
    let aiFinished = 0;
    core.on('ai.finished', () => aiFinished++);
    const aiPreview = await call('ai.context', () => core.ai.context({ request: aiRequest }));
    await call('ai.complete', () => core.ai.complete({ contextHash: aiPreview.hash }));
    const aiSecond = await core.ai.complete({
      contextHash: (await core.ai.context({ request: aiRequest })).hash,
    });
    await call('ai.cancel', () => core.ai.cancel({ runId: aiSecond.runId }));
    await until(() => aiFinished === 2);
    await call('ai.providers.remove', () => core.ai.providers.remove({ id: provider.id }));
    await core.ai.setEnabled({ enabled: false });
    // sync.* (WP 5.20, 2.47.0): on to a folder with secrets encrypted, a passphrase, a run, the empty list, then off.
    await call('sync.status', () => core.sync.status());
    await call('sync.configure', () =>
      core.sync.configure({
        target: { kind: 'folder', path: '/Users/dev/Sync' },
        scopes: ['settings'],
        secrets: 'encrypt',
      }),
    );
    await call('sync.setPassphrase', () =>
      core.sync.setPassphrase({ passphrase: 'a long enough passphrase' }),
    );
    await call('sync.now', () => core.sync.now());
    await call('sync.items', () => core.sync.items());
    await expect(core.sync.resolve({ itemIds: ['gone'], keep: 'local' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    called.add('sync.resolve');
    await call('sync.disable', () => core.sync.disable());
    // accounts and review (WP 14.1): sign in with a token, then sign off on acme/shop#128 tested at a URL.
    const flow = await call('accounts.signIn.start', () => core.accounts.signIn.start({ kind: 'github' }));
    await call('accounts.signIn.cancel', () => core.accounts.signIn.cancel({ flowId: flow.flowId }));
    const account = await call('accounts.addToken', () =>
      core.accounts.addToken({ kind: 'github', token: 'ghp_mock' }),
    );
    await call('accounts.list', () => core.accounts.list());
    await call('accounts.test', () => core.accounts.test({ accountId: account.id }));
    const { repository } = await call('review.repositories.resolve', () =>
      core.review.repositories.resolve({ text: 'acme/shop' }),
    );
    await call('review.repositories.list', () => core.review.repositories.list({ accountId: account.id }));
    await call('review.pulls.list', () => core.review.pulls.list({ repository, filter: 'all' }));
    const pr = await call('review.pulls.get', () => core.review.pulls.get({ repository, number: 128 }));
    await call('review.checklists.list', () =>
      core.review.checklists.list({ repository, baseRef: pr.baseRef }),
    );
    const started = await call('review.sessions.start', () =>
      core.review.sessions.start({ repository, number: 128, checklist: { kind: 'file', id: 'smoke' } }),
    );
    const sessionId = started.id;
    await call('review.sessions.update', () =>
      core.review.sessions.update({
        sessionId,
        patch: { target: { kind: 'url', url: 'http://127.0.0.1:8000' } },
      }),
    );
    for (const step of started.steps)
      await call('review.sessions.setStep', () =>
        core.review.sessions.setStep({ sessionId, stepId: step.id, result: 'pass' }),
      );
    await call('review.sessions.list', () => core.review.sessions.list({ repository }));
    await call('review.sessions.get', () => core.review.sessions.get({ sessionId }));
    const signOff = await call('review.submit.preview', () =>
      core.review.submit.preview({ sessionId, verdict: 'approve', summary: 'Looks good.' }),
    );
    await call('review.submit.post', () =>
      core.review.submit.post({ sessionId, previewHash: signOff.previewHash }),
    );
    await call('review.sessions.remove', () => core.review.sessions.remove({ sessionId }));
    await call('accounts.remove', () => core.accounts.remove({ accountId: account.id }));
    {
      // Review Phase 2 (plan §6): the `review` scenario's #131 has new commits since ana's approval, with two
      // screenshots, and acme/docs' #12 was retargeted after her Approve.
      const seeded = setup({ scenario: 'review' });
      try {
        const shop = { host: 'github.com', owner: 'acme', name: 'shop' };
        const docs = { ...shop, name: 'docs' };
        const sessions = await seeded.core.review.sessions.list({});
        const vat = sessions.find((s) => s.number === 131)!;
        const guide = sessions.find((s) => s.number === 12)!;
        await call('review.sessions.compare', () =>
          seeded.core.review.sessions.compare({ sessionId: vat.id }),
        );
        const [shot] = await call('review.evidence.list', () =>
          seeded.core.review.evidence.list({ sessionId: vat.id }),
        );
        const updated = await call('review.sessions.updateHead', () =>
          seeded.core.review.sessions.updateHead({ sessionId: vat.id }),
        );
        const { data } = await call('review.evidence.get', () =>
          seeded.core.review.evidence.get({ evidenceId: shot!.id }),
        );
        await call('review.evidence.add', () =>
          seeded.core.review.evidence.add({ sessionId: updated.id, stepId: 'refunds', data }),
        );
        await call('review.evidence.export', () =>
          seeded.core.review.evidence.export({ sessionId: updated.id, path: '/Users/ana/Desktop' }),
        );
        await call('review.evidence.remove', () =>
          seeded.core.review.evidence.remove({ evidenceId: shot!.id }),
        );
        const withdrawal = await call('review.withdraw.preview', () =>
          seeded.core.review.withdraw.preview({ sessionId: guide.id }),
        );
        await call('review.withdraw.post', () =>
          seeded.core.review.withdraw.post({ sessionId: guide.id, previewHash: withdrawal.previewHash }),
        );
        await call('review.preflight', () => seeded.core.review.preflight({ repository: docs, number: 12 }));
        await call('review.approvals.forCommit', () =>
          seeded.core.review.approvals.forCommit({ repository: shop, branch: 'main' }),
        );
        await call('review.pulls.toTest', () => seeded.core.review.pulls.toTest());

        // Review Phase 3 (plan §6.3, §6.4): the storefront's exploratory session, and a review window on #131.
        const explore = sessions.find((s) => s.number === 14)!;
        await call('review.explore.timer', () =>
          seeded.core.review.explore.timer({ sessionId: explore.id, action: 'start' }),
        );
        const notes = await call('review.notes.list', () =>
          seeded.core.review.notes.list({ sessionId: explore.id }),
        );
        const added = await call('review.notes.add', () =>
          seeded.core.review.notes.add({ sessionId: explore.id, kind: 'bug', text: 'Totals off by a cent' }),
        );
        await call('review.notes.update', () =>
          seeded.core.review.notes.update({ noteId: added.id, kind: 'idea' }),
        );
        await call('review.notes.remove', () => seeded.core.review.notes.remove({ noteId: notes[0]!.id }));
        const wrapUp = await call('review.explore.preview', () =>
          seeded.core.review.explore.preview({ sessionId: explore.id, summary: 'Two bugs in discounts.' }),
        );
        await call('review.explore.post', () =>
          seeded.core.review.explore.post({ sessionId: explore.id, previewHash: wrapUp.previewHash }),
        );
        await seeded.core.review.sessions.update({
          sessionId: updated.id,
          patch: { target: { kind: 'url', url: 'http://pr-131.shop.localhost:8180/' } },
        });
        const window = await call('review.browser.open', () =>
          seeded.core.review.browser.open({ sessionId: updated.id }),
        );
        await call('review.browser.allow', () =>
          seeded.core.review.browser.allow({
            browserId: window.id,
            host: 'fonts.bunny.net',
            port: 443,
            remember: true,
          }),
        );
        await call('review.browser.navigate', () =>
          seeded.core.review.browser.navigate({ browserId: window.id, to: 'reload' }),
        );
        await call('review.browser.hosts', () => seeded.core.review.browser.hosts({ repository: shop }));
        await call('review.browser.forget', () =>
          seeded.core.review.browser.forget({ repository: shop, host: 'fonts.bunny.net', port: 443 }),
        );
        const { capture } = await call('review.browser.capture', () =>
          seeded.core.review.browser.capture({ browserId: window.id, stepId: 'refunds' }),
        );
        await call('review.browser.overlay', () =>
          seeded.core.review.browser.overlay({
            browserId: window.id,
            image: data,
            opacity: 0.5,
            offset: { x: 0, y: 0 },
            follow: false,
          }),
        );
        await call('review.browser.list', () => seeded.core.review.browser.list());
        await call('review.captures.list', () => seeded.core.review.captures.list({ sessionId: updated.id }));
        await call('review.captures.get', () => seeded.core.review.captures.get({ captureId: capture.id }));
        // WP 14.14a (2.35.0): a finding filed from the captured step, previewed, posted and removed.
        const finding = await call('review.findings.create', () =>
          seeded.core.review.findings.create({
            sessionId: updated.id,
            stepId: 'refunds',
            title: 'Refunding fails',
          }),
        );
        await call('review.findings.list', () => seeded.core.review.findings.list({ sessionId: updated.id }));
        await call('review.findings.get', () => seeded.core.review.findings.get({ findingId: finding.id }));
        const preview = await call('review.findings.preview', () =>
          seeded.core.review.findings.preview({ findingId: finding.id, as: 'comment' }),
        );
        await call('review.findings.post', () =>
          seeded.core.review.findings.post({ findingId: finding.id, previewHash: preview.previewHash }),
        );
        await call('review.findings.tracking', () =>
          seeded.core.review.findings.tracking({ sessionId: updated.id }),
        );
        await call('review.findings.stepStarted', () =>
          seeded.core.review.findings.stepStarted({ sessionId: updated.id, stepId: 'refunds' }),
        );
        await call('review.findings.track', () =>
          seeded.core.review.findings.track({ sessionId: updated.id, on: false }),
        );
        await call('review.findings.remove', () =>
          seeded.core.review.findings.remove({ findingId: finding.id }),
        );
        await call('review.captures.remove', () =>
          seeded.core.review.captures.remove({ captureId: capture.id }),
        );
        await call('review.browser.close', () => seeded.core.review.browser.close({ browserId: window.id }));
        // Phase 3 plan §3.2.4 (2.73.0): what suggesting steps would send; with AI off here, why it can't.
        await call('review.steps.suggest', () => seeded.core.review.steps.suggest({ sessionId: updated.id }));
        // Plan §3.5 (2.74.0): the image CI built from the tested commit, or why there is none.
        await call('review.images.forSession', () =>
          seeded.core.review.images.forSession({ sessionId: updated.id }),
        );
        // Plan §3.6 (2.65.0): #131's branch site, signed in as a persona, beside the base site.
        await seeded.core.review.sessions.update({
          sessionId: updated.id,
          patch: { target: { kind: 'site', branch: 'pr-131', siteId: null } },
        });
        const [admin] = await call('review.browser.personas', () =>
          seeded.core.review.browser.personas({ sessionId: updated.id }),
        );
        const sideBySide = await seeded.core.review.browser.open({
          sessionId: updated.id,
          persona: admin!.id,
          baseSiteId: 'site-base',
        });
        await call('review.browser.sync', () =>
          seeded.core.review.browser.sync({ browserId: sideBySide.id, from: 'branch' }),
        );
        await seeded.core.review.browser.close({ browserId: sideBySide.id });
      } finally {
        seeded.close();
      }
    }
    {
      // The deploy applet (WP 15.4): shop's recipe gains a local environment, whose `allow` rung deploys and rolls back
      // without asking; staging asks (confirm) before it activates.
      const projectId = codeProject.id;
      const { section } = await call('deploy.recipe.get', () => core.deploy.recipe.get({ projectId }));
      await call('deploy.recipe.suggest', () => core.deploy.recipe.suggest({ projectId }));
      await call('deploy.recipe.save', () =>
        core.deploy.recipe.save({
          projectId,
          section: {
            ...section!,
            environments: { ...section!.environments, local: { path: '/var/www/shop-local' } },
          },
        }),
      );
      const box = await core.servers.create({ draft: { ...serverDraft, name: 'box', environment: 'local' } });
      for (const environmentKey of ['local', 'staging'])
        await core.projects.link({
          projectId,
          environmentKey,
          applet: 'shared',
          kind: 'server',
          targetId: box.id,
        });
      // Main's "Run a program?" box approves each environment's recipe before it runs (the mock approves it).
      await call('deploy.recipe.approve', () =>
        core.deploy.recipe.approve({ projectId, environmentKey: 'local' }),
      );
      await core.deploy.recipe.approve({ projectId, environmentKey: 'staging' });
      await call('deploy.targets.list', () => core.deploy.targets.list({ projectId }));
      await call('deploy.inspect', () => core.deploy.inspect({ projectId, environmentKey: 'local' }));
      const states = new Map<string, string>();
      const offChanged = core.on('deploy.run.changed', ({ run }) => states.set(run.deployId, run.state));
      const local = { projectId, environmentKey: 'local' };
      const first = await call('deploy.start', () => core.deploy.start(local));
      await until(() => states.get(first.deployId) === 'succeeded');
      const second = await core.deploy.start(local);
      await until(() => states.get(second.deployId) === 'succeeded');
      const { releases } = await call('deploy.releases.list', () => core.deploy.releases.list(local));
      await call('deploy.pending', () => core.deploy.pending(local));
      const back = await call('deploy.rollback', () =>
        core.deploy.rollback({ ...local, releaseId: releases.items.find((r) => !r.current)!.releaseId }),
      );
      await until(() => states.get(back.deployId) === 'succeeded');
      const staging = { projectId, environmentKey: 'staging' };
      const offApprove = core.on('prompt.request', (prompt) => {
        if (prompt.kind === 'confirm')
          void core.prompts.respond({
            promptId: prompt.promptId,
            response: { kind: 'confirm', confirmed: true },
          });
      });
      const staged = await core.deploy.start(staging);
      await until(() => states.get(staged.deployId) === 'awaitingApproval');
      await call('deploy.runs.watch', () => core.deploy.runs.watch(staged));
      const { hash } = await call('deploy.refreshPlan', () => core.deploy.refreshPlan(staged));
      await call('deploy.approve', () => core.deploy.approve({ ...staged, planHash: hash }));
      await until(() => states.get(staged.deployId) === 'succeeded');
      await call('deploy.runs.unwatch', () => core.deploy.runs.unwatch(staged));
      const discarded = await core.deploy.start(staging);
      await until(() => states.get(discarded.deployId) === 'awaitingApproval');
      await call('deploy.cancel', () => core.deploy.cancel(discarded));
      await call('deploy.runs.list', () => core.deploy.runs.list({ projectId, limit: 2 }));
      await call('deploy.runs.get', () => core.deploy.runs.get(first));
      await call('deploy.runs.log', () => core.deploy.runs.log({ ...first, offset: 0 }));
      offChanged();
      // Breaking a lock needs an abandoned one: the deploy scenario's production holds a teammate's.
      const seeded = setup({ scenario: 'deploy' });
      try {
        const shop = { projectId: PROJECT_IDS.shop, environmentKey: 'production' };
        const checks = await seeded.core.deploy.inspect(shop);
        const deployId = checks.find((c) => c.id === 'lock')?.lock?.deployId ?? '';
        seeded.core.on('prompt.request', (prompt) => {
          if (prompt.kind === 'confirm')
            void seeded.core.prompts.respond({
              promptId: prompt.promptId,
              response: { kind: 'confirm', confirmed: true },
            });
        });
        await call('deploy.lock.break', () => seeded.core.deploy.lock.break({ ...shop, deployId }));
        // Deploy Phase 2 (deploy Phase 2 plan §5): recent runs, the .env keys and deploy key, and the Server page,
        // on the deploy scenario's shop-staging.
        const staged = { projectId: PROJECT_IDS.shop, environmentKey: 'staging' };
        const serverId = SAVED_SERVER_IDS.shopStaging;
        await call('deploy.runs.recent', () => seeded.core.deploy.runs.recent({ limit: 3 }));
        await call('deploy.env.keys', () => seeded.core.deploy.env.keys(staged));
        await call('deploy.env.set', () =>
          seeded.core.deploy.env.set({ ...staged, changes: [{ name: 'MAIL_PASSWORD', secret: 'pw' }] }),
        );
        await call('deploy.env.changedSince', () =>
          seeded.core.deploy.env.changedSince({ deployId: 'dep_seed_staging_2' }),
        );
        const { host } = await call('deploy.repoKey.get', () => seeded.core.deploy.repoKey.get(staged));
        await call('deploy.repoKey.create', () => seeded.core.deploy.repoKey.create(staged));
        await call('deploy.repoKey.trustHost', () =>
          seeded.core.deploy.repoKey.trustHost({
            ...staged,
            fingerprint: host!.fingerprints[0]!.fingerprint,
          }),
        );
        await call('deploy.servers.probe', () => seeded.core.deploy.servers.probe({ serverId }));
        await call('deploy.servers.state', () => seeded.core.deploy.servers.state({ serverId }));
        const discarded = await call('deploy.changes.plan', () =>
          seeded.core.deploy.changes.plan({
            serverId,
            request: { area: 'cron', ...staged, action: 'apply' },
          }),
        );
        await call('deploy.changes.discard', () =>
          seeded.core.deploy.changes.discard({ changeSetId: discarded.changeSetId }),
        );
        const changes = await seeded.core.deploy.changes.plan({
          serverId,
          request: { area: 'service', service: 'redis', action: 'restart' },
        });
        const { jobId } = await call('deploy.changes.apply', () =>
          seeded.core.deploy.changes.apply({ changeSetId: changes.changeSetId, hash: changes.hash }),
        );
        await call('deploy.jobs.watch', () => seeded.core.deploy.jobs.watch({ jobId }));
        await call('deploy.jobs.cancel', () => seeded.core.deploy.jobs.cancel({ jobId }));
        await call('deploy.jobs.unwatch', () => seeded.core.deploy.jobs.unwatch({ jobId }));
        await call('deploy.jobs.get', () => seeded.core.deploy.jobs.get({ jobId }));
        await call('deploy.jobs.log', () => seeded.core.deploy.jobs.log({ jobId, offset: 0 }));
        await call('deploy.jobs.list', () => seeded.core.deploy.jobs.list({ serverId }));
        // Deploy Phase 3 (deploy Phase 3 plan §5): provisioning, on the deploy scenario's fresh-1.
        const fresh = SAVED_SERVER_IDS.fresh1;
        const check = await call('deploy.provision.check', () =>
          seeded.core.deploy.provision.check({ serverId: fresh }),
        );
        const dropped = await call('deploy.provision.plan', () =>
          seeded.core.deploy.provision.plan({ serverId: fresh, profile: check.suggested }),
        );
        await call('deploy.provision.discard', () =>
          seeded.core.deploy.provision.discard({ planId: dropped.planId }),
        );
        const plan = await seeded.core.deploy.provision.plan({ serverId: fresh, profile: check.suggested });
        const { provisionId } = await call('deploy.provision.apply', () =>
          seeded.core.deploy.provision.apply({ planId: plan.planId, hash: plan.hash }),
        );
        await call('deploy.provision.get', () => seeded.core.deploy.provision.get({ provisionId }));
        await call('deploy.provision.list', () => seeded.core.deploy.provision.list({ serverId: fresh }));
        await call('deploy.provision.cancel', () => seeded.core.deploy.provision.cancel({ provisionId }));
        // half-1's run was lost by this machine's core: only an explicit Continue goes on with it.
        await call('deploy.provision.resume', () =>
          seeded.core.deploy.provision.resume({ provisionId: 'prov_seed_half_1' }),
        );
        // Deploy Phase 4 (deploy Phase 4 plan §5): smoke checks, logs, the audit, timers and push-to-deploy, on
        // shop's staging and shop-staging.
        const { smokeRunId } = await call('deploy.smoke.run', () =>
          seeded.core.deploy.smoke.run({ deployId: 'dep_seed_staging_1' }),
        );
        await call('deploy.smoke.get', () => seeded.core.deploy.smoke.get({ smokeRunId }));
        await call('deploy.smoke.list', () => seeded.core.deploy.smoke.list(staged));
        await call('deploy.logs.sources', () => seeded.core.deploy.logs.sources(staged));
        await call('deploy.logs.read', () => seeded.core.deploy.logs.read({ ...staged, source: 'app' }));
        const { followId } = await call('deploy.logs.follow', () =>
          seeded.core.deploy.logs.follow({ ...staged, source: 'app' }),
        );
        await call('deploy.logs.unfollow', () => seeded.core.deploy.logs.unfollow({ followId }));
        await call('deploy.audit.run', () => seeded.core.deploy.audit.run({ serverId }));
        await call('deploy.audit.last', () => seeded.core.deploy.audit.last({ serverId }));
        await call('deploy.backups.list', () => seeded.core.deploy.backups.list({ serverId }));
        const [nightly] = (await seeded.core.deploy.backups.list({ serverId })).backups;
        await call('deploy.backups.download', () =>
          seeded.core.deploy.backups.download({
            serverId,
            slug: nightly!.slug,
            dump: nightly!.dumps[0]!.name,
            path: '/tmp/nightly.sql.gz',
          }),
        );
        await call('deploy.heartbeats.setUrl', () =>
          seeded.core.deploy.heartbeats.setUrl({
            serverId,
            slug: 'shop',
            secret: 'https://ping.example.com/new',
          }),
        );
        await call('deploy.heartbeats.list', () => seeded.core.deploy.heartbeats.list({ serverId }));
        await call('deploy.ci.status', () => seeded.core.deploy.ci.status(staged));
        const droppedCi = await call('deploy.ci.plan', () =>
          seeded.core.deploy.ci.plan({ ...staged, action: 'install' }),
        );
        await call('deploy.ci.discard', () => seeded.core.deploy.ci.discard({ planId: droppedCi.planId }));
        const ci = await seeded.core.deploy.ci.plan({ ...staged, action: 'install' });
        await call('deploy.ci.apply', () =>
          seeded.core.deploy.ci.apply({ planId: ci.planId, hash: ci.hash }),
        );
        await call('deploy.ci.writeWorkflow', () =>
          seeded.core.deploy.ci.writeWorkflow({ ...staged, hash: ci.workflow!.hash }),
        );
      } finally {
        seeded.close();
      }
      offApprove();
    }

    // monitor.* (monitor applet design §4.13; contracts 2.58.0–2.64.0): the monitor scenario's watched web-1, its root
    // record, staging-1 and db-1. Each change set is approved by answering its confirm, typed ones with their text.
    {
      const seeded = setup({ scenario: 'monitor' });
      const m = seeded.core.monitor;
      const offConfirm = seeded.core.on('prompt.request', (prompt) => {
        if (prompt.kind === 'confirm')
          void seeded.core.prompts.respond({
            promptId: prompt.promptId,
            response: {
              kind: 'confirm',
              confirmed: true,
              ...(prompt.typed ? { typedText: prompt.typed.expected } : {}),
            },
          });
      });
      try {
        const { watched, available } = await call('monitor.servers.list', () => m.servers.list({}));
        const named = (name: string) => watched.find((server) => server.name === name)!.serverId;
        const web1 = named('web-1');
        const staging = named('staging-1');
        const db1 = named('db-1');
        const root = available.find((server) => server.name === 'web-1 (root)')!.serverId;
        const serverId = web1;
        await call('monitor.servers.get', () => m.servers.get({ serverId }));
        await call('monitor.servers.focus', () => m.servers.focus({ serverId }));
        await call('monitor.servers.unfocus', () => m.servers.unfocus({ serverId }));
        await call('monitor.servers.check', () => m.servers.check({ serverId, checks: ['cycle'] }));
        await call('monitor.servers.setLogin', () => m.servers.setLogin({ serverId, loginServerId: root }));
        await call('monitor.health.series', () =>
          m.health.series({
            serverId,
            metrics: ['cpu.busy'],
            from: new Date(Date.now() - 3_600_000).toISOString(),
            to: new Date().toISOString(),
            maxPoints: 60,
          }),
        );
        await call('monitor.services.list', () => m.services.list({ serverId }));
        await call('monitor.services.pin', () =>
          m.services.pin({ serverId, unit: 'nginx.service', pinned: true }),
        );
        await call('monitor.sites.list', () => m.sites.list({ serverId }));
        await call('monitor.logs.sources', () => m.logs.sources({ serverId }));
        await call('monitor.logs.search', () => m.logs.search({ serverId, filter: {}, limit: 20 }));
        const added = await call('monitor.logs.addSource', () =>
          m.logs.addSource({
            serverId,
            path: '/home/deploy/shop/shared/storage/logs/import.log',
            kind: 'laravel',
          }),
        );
        await call('monitor.logs.setSource', () =>
          m.logs.setSource({ serverId, sourceId: added.id, enabled: false }),
        );
        await call('monitor.logs.removeSource', () => m.logs.removeSource({ serverId, sourceId: added.id }));
        await call('monitor.logs.live', () => m.logs.live({ serverId, on: true }));
        const { groups } = await call('monitor.errors.list', () => m.errors.list({ serverId }));
        const groupId = groups[0]!.groupId;
        await call('monitor.errors.get', () => m.errors.get({ groupId }));
        await call('monitor.errors.setStatus', () => m.errors.setStatus({ groupId, status: 'resolved' }));
        const { alerts } = await call('monitor.alerts.list', () => m.alerts.list({}));
        await call('monitor.alerts.snooze', () =>
          m.alerts.snooze({
            alertId: alerts[0]!.alertId,
            until: new Date(Date.now() + 3_600_000).toISOString(),
          }),
        );
        await call('monitor.rules.setForServer', () =>
          m.rules.setForServer({ serverId, ruleId: 'disk', enabled: false }),
        );
        await call('monitor.updates.get', () => m.updates.get({ serverId }));
        const updates = await call('monitor.updates.plan', () =>
          m.updates.plan({ serverId, packages: 'security' }),
        );
        await call('monitor.updates.apply', () =>
          m.updates.apply({ planId: updates.planId, hash: updates.hash }),
        );
        await call('monitor.reboot.get', () => m.reboot.get({ serverId }));
        const reboot = await call('monitor.reboot.plan', () => m.reboot.plan({ serverId }));
        await call('monitor.reboot.apply', () =>
          m.reboot.apply({ planId: reboot.planId, hash: reboot.hash }),
        );
        await call('monitor.reboot.cancel', () => m.reboot.cancel({ serverId }));
        const restart = await call('monitor.restart.plan', () =>
          m.restart.plan({ serverId, units: ['nginx.service'] }),
        );
        await call('monitor.restart.apply', () =>
          m.restart.apply({ planId: restart.planId, hash: restart.hash }),
        );
        // Phase 2: the data feeds, a scan, the inventory and its findings, end of life, hardening and certificates.
        await seeded.core.settings.set({ key: 'monitor.vulnerabilityData', value: true });
        await call('monitor.feeds.status', () => m.feeds.status({}));
        await call('monitor.feeds.refresh', () => m.feeds.refresh({ feed: 'osv' }));
        const { scanId } = await call('monitor.scans.run', () => m.scans.run({ serverId }));
        await call('monitor.scans.get', () => m.scans.get({ scanId }));
        await call('monitor.scans.list', () => m.scans.list({ serverId }));
        await call('monitor.inventory.list', () => m.inventory.list({ serverId }));
        const { findings } = await call('monitor.vulns.list', () => m.vulns.list({ serverId }));
        const findingId = findings[0]!.findingId;
        await call('monitor.vulns.get', () => m.vulns.get({ findingId }));
        await call('monitor.vulns.ignore', () =>
          m.vulns.ignore({ findingId, reason: 'Not reachable', team: false }),
        );
        await call('monitor.vulns.unignore', () => m.vulns.unignore({ findingId }));
        await call('monitor.eol.list', () => m.eol.list({ serverId }));
        await call('monitor.hardening.list', () => m.hardening.list({ serverId }));
        await call('monitor.certificates.list', () => m.certificates.list({ serverId: staging }));
        // Phase 3: the watcher and its channels, taken write-only.
        await call('monitor.watcher.get', () => m.watcher.get({ serverId }));
        await call('monitor.channels.setWebhook', () =>
          m.channels.setWebhook({
            serverId,
            format: 'slack',
            secret: 'https://hooks.slack.com/services/T0/B0/x',
          }),
        );
        await call('monitor.channels.setEmail', () =>
          m.channels.setEmail({ serverId, secret: 'ops@example.com' }),
        );
        const watcher = await call('monitor.watcher.plan', () =>
          m.watcher.plan({ serverId, channels: { webhook: true, email: false } }),
        );
        await call('monitor.watcher.apply', () =>
          m.watcher.apply({ planId: watcher.planId, hash: watcher.hash }),
        );
        await call('monitor.watcher.remove', () => m.watcher.remove({ serverId }));
        await call('monitor.channels.clear', () => m.channels.clear({ serverId, channel: 'email' }));
        await call('monitor.servers.mute', () => m.servers.mute({ serverId, until: 'forever' }));
        await call('monitor.servers.unwatch', () =>
          m.servers.unwatch({ serverId: staging, deleteData: false }),
        );
        await call('monitor.servers.watch', () => m.servers.watch({ serverId: staging }));
        await call('monitor.servers.deleteData', () => m.servers.deleteData({ serverId: db1 }));
      } finally {
        offConfirm();
        seeded.close();
      }
    }

    // connections.fromEnv (B7, 2.72.0): shop's site's `.env` in the sites scenario fills the form; the save takes its
    // password from `.env`.
    {
      const seeded = setup({ scenario: 'sites' });
      try {
        const [shopSite] = await seeded.core.sites.list({ projectId: PROJECT_IDS.shop });
        const filled = await call('connections.fromEnv', () =>
          seeded.core.connections.fromEnv({ siteId: shopSite!.id }),
        );
        await seeded.core.connections.save({ draft: filled.draft, passwordFrom: filled.passwordFrom! });
      } finally {
        seeded.close();
      }
    }

    // connections.proposals.* (2.84.0): no agent proposes in the mock yet, so the list is empty, and a dismiss of an id
    // that's gone does nothing.
    expect(await call('connections.proposals.list', () => core.connections.proposals.list())).toEqual([]);
    await call('connections.proposals.dismiss', () =>
      core.connections.proposals.dismiss({ id: 'prop_gone' }),
    );

    expect([...called].sort()).toEqual((Object.keys(CORE_METHODS) as CoreMethodName[]).sort());
    // Every method, through five scenarios: about 20 s on a loaded machine (2026-11-14), so three times that.
  }, 60_000);
});

import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';

import {
  CORE_EVENTS,
  CORE_METHODS,
  MAIN_METHODS,
  SQL_FILE_FORGET_KEEP_MAX,
  SQL_FILE_INVALID_REASONS,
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
  'connections.fromEnv',
  // 2.84.0.
  'connections.proposals.list',
  'connections.proposals.dismiss',
  'connections.delete',
  'connections.duplicate',
  'connections.move',
  'connections.parseUrl',
  'connections.exportFile',
  'connections.importFile',
  'connections.test',
  'connections.cloud.tools',
  'connections.cloud.awsProfiles',
  'connections.cloud.kubeContexts',
  'connections.cloud.kubeNamespaces',
  'connections.cloud.kubeTargets',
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
  // 2.77.0: the PHP picker's runtimes, Lerd's wrapper among them.
  'code.runtimes',
  'code.classNames',
  // Query-lens design §7
  'code.apply',
  'code.lint',
  'code.queries.inline',
  'code.history.list',
  'code.history.get',
  'code.history.remove',
  'code.history.clear',
  'code.exportMarkdown',
  // Suite principles and shell §3.4, §4, §5, §6, §7
  'app.openInEditor',
  'egress.ledger',
  'egress.export',
  'safety.effectivePolicy',
  'timeline.list',
  'timeline.export',
  'notifications.list',
  'notifications.markRead',
  // Database 1.x §6.2
  'sqlFiles.read',
  'sqlFiles.write',
  'sqlFiles.stat',
  'sqlFiles.forget',
  // WP 4.1 for WPs 5.9–5.12: Visual EXPLAIN, server activity, users and privileges, schema diff
  'explain.plan',
  'explain.export',
  'explain.running',
  'activity.list',
  'activity.locks',
  'activity.kill',
  'activity.status',
  'activity.variables',
  'users.list',
  'users.privileges',
  'users.preview',
  'users.apply',
  'diff.compare',
  'diff.script',
  'diff.apply',
  // WP 5.13: snippet files
  'snippets.readFile',
  'snippets.writeFile',
  // WP 5.8: ER diagrams
  'schema.tables',
  'diagram.export',
  // WP 5.15: charts from results
  'chart.data',
  'chart.export',
  // Local sites design §4.2 and §9.2 (WP 13.1)
  'sites.list',
  'sites.get',
  'sites.detect',
  'sites.create',
  'sites.update',
  'sites.remove',
  'sites.start',
  'sites.restart',
  'sites.stop',
  'sites.logs.read',
  'sites.logs.follow',
  'sites.logs.unfollow',
  'sites.logs.clear',
  'sites.runtimes',
  'sites.checks',
  'sites.branches.plan',
  'sites.branches.apply',
  'sites.branches.cancel',
  'sites.images.plan',
  'sites.images.apply',
  'sites.images.cancel',
  'sites.branches.get',
  'sites.branches.refs', // beyond spec §9.1: the Run branch dialog's suggestions (2.21.0)
  // Local sites design §4.3, §8 and §10 (WP 13.6, 2.28.0)
  'sites.recipe.get',
  'sites.recipe.suggest',
  'sites.recipe.save',
  'sites.services.list',
  'sites.services.start',
  'sites.services.stop',
  'sites.services.add',
  'sites.services.logs',
  'sites.fixCheck',
  // Local sites Phase 3 (plan §5, 2.32.0)
  'sites.managed.list',
  'sites.managed.install',
  'sites.managed.cancel',
  'sites.managed.remove',
  'sites.system.list',
  'sites.system.preview',
  'sites.system.apply',
  'sites.system.undo',
  'sites.system.check',
  'sites.native.list',
  'sites.native.start',
  'sites.native.stop',
  'sites.native.logs',
  'sites.native.remove',
  'sites.native.entities.list', // B8 (2.76.0): an S3 service's buckets
  'sites.native.entities.create',
  'sites.native.entities.empty',
  'sites.native.entities.remove',
  'sites.services.copyEnv', // B8 (2.78.0): .env lines with a hidden value, through main's clipboard
  'sites.shares.tools',
  'sites.shares.start',
  'sites.shares.stop',
  'sites.shares.setToken',
  'sites.shares.link',
  'sites.parity',
  'sites.branches.worktrees',
  'sites.branches.adopt',
  // Review design §3.6 (WP 14.1): the shared accounts.* namespace and the review applet's
  'accounts.list',
  'accounts.signIn.start',
  'accounts.signIn.cancel',
  'accounts.addToken',
  'accounts.test',
  'accounts.remove',
  'review.repositories.resolve',
  'review.repositories.list',
  'review.pulls.list',
  'review.pulls.get',
  'review.checklists.list',
  'review.sessions.list',
  'review.sessions.get',
  'review.sessions.remove',
  'review.sessions.start',
  'review.sessions.update',
  'review.sessions.setStep',
  'review.submit.preview',
  'review.submit.post',
  'review.sessions.compare',
  'review.sessions.updateHead',
  // Review Phase 3 plan §3.2.4 (2.71.0)
  'review.steps.suggest',
  // Review Phase 3 plan §3.5 (2.74.0)
  'review.images.forSession',
  'review.withdraw.preview',
  'review.withdraw.post',
  'review.pulls.toTest',
  'review.evidence.add',
  'review.evidence.list',
  'review.evidence.get',
  'review.evidence.remove',
  'review.evidence.export',
  'review.preflight',
  'review.approvals.forCommit',
  // Review Phase 3 plan §6.3 and §6.4 (2.33.0)
  'review.explore.timer',
  'review.explore.preview',
  'review.explore.post',
  'review.notes.list',
  'review.notes.add',
  'review.notes.update',
  'review.notes.remove',
  'review.browser.open',
  'review.browser.navigate',
  'review.browser.allow',
  'review.browser.hosts',
  'review.browser.forget',
  'review.browser.capture',
  'review.browser.overlay',
  'review.browser.close',
  'review.browser.list',
  // Review Phase 3 plan §3.6 (2.65.0)
  'review.browser.personas',
  'review.browser.sync',
  'review.captures.list',
  'review.captures.get',
  'review.captures.remove',
  'review.findings.create',
  'review.findings.list',
  'review.findings.get',
  'review.findings.remove',
  'review.findings.preview',
  'review.findings.post',
  'review.findings.tracking',
  'review.findings.track',
  'review.findings.stepStarted',
  // Deploy applet design §3.8
  'deploy.recipe.get',
  'deploy.recipe.suggest',
  'deploy.recipe.save',
  'deploy.recipe.approve',
  'deploy.targets.list',
  'deploy.inspect',
  'deploy.start',
  'deploy.rollback',
  'deploy.approve',
  'deploy.refreshPlan',
  'deploy.cancel',
  'deploy.runs.list',
  'deploy.runs.get',
  'deploy.runs.watch',
  'deploy.runs.unwatch',
  'deploy.runs.log',
  'deploy.releases.list',
  'deploy.pending',
  'deploy.lock.break',
  // Deploy Phase 2 (deploy Phase 2 plan §5, 2.29.0): recent runs, the .env keys and deploy key, the Server page.
  'deploy.runs.recent',
  'deploy.env.keys',
  'deploy.env.set',
  'deploy.env.changedSince',
  'deploy.repoKey.get',
  'deploy.repoKey.create',
  'deploy.repoKey.trustHost',
  'deploy.servers.probe',
  'deploy.servers.state',
  'deploy.changes.plan',
  'deploy.changes.apply',
  'deploy.changes.discard',
  'deploy.jobs.list',
  'deploy.jobs.get',
  'deploy.jobs.watch',
  'deploy.jobs.unwatch',
  'deploy.jobs.cancel',
  'deploy.jobs.log',
  // Deploy Phase 3 (deploy Phase 3 plan §5, 2.31.0): provisioning.
  'deploy.provision.check',
  'deploy.provision.plan',
  'deploy.provision.apply',
  'deploy.provision.discard',
  'deploy.provision.get',
  'deploy.provision.list',
  'deploy.provision.cancel',
  'deploy.provision.resume',
  // Deploy Phase 4 (deploy Phase 4 plan §5, 2.36.0): smoke checks, logs, the audit, timers and push-to-deploy.
  'deploy.smoke.run',
  'deploy.smoke.get',
  'deploy.smoke.list',
  'deploy.logs.sources',
  'deploy.logs.read',
  'deploy.logs.follow',
  'deploy.logs.unfollow',
  'deploy.audit.run',
  'deploy.audit.last',
  'deploy.backups.list',
  'deploy.backups.download',
  'deploy.heartbeats.list',
  'deploy.heartbeats.setUrl',
  'deploy.ci.status',
  'deploy.ci.plan',
  'deploy.ci.apply',
  'deploy.ci.discard',
  'deploy.ci.writeWorkflow',
  // Monitor applet design §4.13 (WP 16.1, 2.58.0): Phase 1.
  'monitor.servers.list',
  'monitor.servers.watch',
  'monitor.servers.unwatch',
  'monitor.servers.setLogin',
  'monitor.servers.get',
  'monitor.servers.focus',
  'monitor.servers.unfocus',
  'monitor.servers.mute',
  'monitor.servers.deleteData',
  'monitor.servers.check',
  'monitor.health.series',
  'monitor.services.list',
  'monitor.services.pin',
  'monitor.logs.sources',
  'monitor.logs.setSource',
  'monitor.logs.addSource',
  'monitor.logs.removeSource',
  'monitor.logs.search',
  'monitor.logs.live',
  'monitor.errors.list',
  'monitor.errors.get',
  'monitor.errors.setStatus',
  'monitor.updates.get',
  'monitor.alerts.list',
  'monitor.alerts.snooze',
  'monitor.rules.setForServer',
  // Monitor applet design §4.13 Phase 2 (2.59.0).
  'monitor.feeds.status',
  'monitor.feeds.refresh',
  'monitor.scans.run',
  'monitor.scans.get',
  'monitor.scans.list',
  'monitor.inventory.list',
  'monitor.vulns.list',
  'monitor.vulns.get',
  'monitor.vulns.ignore',
  'monitor.vulns.unignore',
  'monitor.hardening.list',
  'monitor.certificates.list',
  'monitor.eol.list',
  // Monitor applet design §4.13 Phase 3 (2.61.0).
  'monitor.updates.plan',
  'monitor.updates.apply',
  'monitor.reboot.plan',
  'monitor.reboot.apply',
  'monitor.reboot.cancel',
  'monitor.reboot.get',
  'monitor.restart.plan',
  'monitor.restart.apply',
  'monitor.watcher.get',
  'monitor.watcher.plan',
  'monitor.watcher.remove',
  'monitor.watcher.apply',
  'monitor.channels.setWebhook',
  'monitor.channels.setEmail',
  'monitor.channels.clear',
  // Server observability (2.64.0).
  'monitor.sites.list',
  // Capture and snapshot design §8.2 and §16.2 (2.34.0): the shared capture.* and snapshots.* namespaces.
  'capture.requests.list',
  'capture.requests.get',
  'capture.requests.clear',
  'capture.mode.get',
  'capture.mode.set',
  'capture.export',
  'snapshots.list',
  'snapshots.plan',
  'snapshots.apply',
  'snapshots.diff.get',
  // WP 5.18 (2.39.0, 02 §5.ap): the suite MCP server's settings and status.
  'mcp.status',
  'mcp.setEnabled',
  'mcp.access.list',
  'mcp.access.set',
  'mcp.sources.set',
  'mcp.rotateToken',
  'mcp.snippets',
  'mcp.activity.list',
  // WPs 5.16 and 5.17 (2.42.0, 02 §5.as): AI providers, each connection's opt-in, the context and completions.
  'ai.status',
  'ai.setEnabled',
  'ai.providers.save',
  'ai.providers.remove',
  'ai.providers.setKey',
  'ai.providers.setDefault',
  'ai.providers.test',
  'ai.providers.models',
  'ai.access.list',
  'ai.access.set',
  'ai.context',
  'ai.complete',
  'ai.cancel',
  // WP 5.20 (2.47.0).
  'sync.status',
  'sync.configure',
  'sync.disable',
  'sync.now',
  'sync.setPassphrase',
  'sync.items',
  'sync.resolve',
  // WP 5.2 (2.48.0).
  'plugins.index',
  'plugins.installed',
  'plugins.install',
  'plugins.installFile',
  'plugins.cancelInstall',
  'plugins.rollback',
  'plugins.uninstall',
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
  'timeline.appended',
  'notification.posted',
  'sites.changed',
  'sites.state',
  'sites.managed.progress',
  'sites.system.changed',
  'sites.native.changed',
  'accounts.changed',
  'review.sessions.changed',
  'review.findings.changed',
  'deploy.run.changed',
  'deploy.job.changed',
  'deploy.provision.changed',
  'deploy.smoke.changed',
  // Monitor applet design §4.13 (2.58.0).
  'monitor.server.changed',
  'monitor.errors.changed',
  'monitor.alert.changed',
  'monitor.scan.changed',
  'monitor.reboot.changed',
  'capture.requests.added',
  'snapshots.changed',
  'mcp.changed',
  'mcp.activity',
  'ai.changed',
  // WP 5.20 (2.47.0).
  'sync.changed',
  'connections.changed',
  'savedQueries.changed',
  // 2.84.0.
  'connections.proposals.changed',
  // WP 5.2 (2.48.0).
  'plugins.changed',
  'plugins.progress',
];
const ORIGIN_ROUTED = [
  'prompt.request',
  'prompt.cancelled',
  'query.statementStarted',
  'query.statementProgress',
  'query.resultOpened',
  'query.resultProgress',
  'query.statementFinished',
  'query.runFinished',
  'job.progress',
  'job.finished',
  'code.run.event',
  'code.run.finished',
  'sites.log',
  'sites.branches.progress',
  'sites.branches.finished',
  'sites.images.progress',
  'sites.images.finished',
  'accounts.signIn.changed',
  'review.browser.changed',
  'deploy.run.output',
  'deploy.run.step',
  'deploy.job.step',
  'deploy.job.output',
  'deploy.logs.lines',
  'monitor.health.sample',
  'monitor.logs.appended',
  'ai.delta',
  'ai.finished',
];

describe('RPC catalog (spec 02 §5)', () => {
  it('has exactly the methods in the spec', () => {
    expect(Object.keys(CORE_METHODS).sort()).toEqual([...SPEC_METHODS].sort());
    expect(Object.keys(CORE_METHODS)).toHaveLength(457);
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
      'main.confirmCommand',
      'main.confirmPlugin',
      'main.confirmProgram',
      'main.copySecret',
      'main.egress.ledger',
      'main.reviewWindow.allow',
      'main.reviewWindow.capture',
      'main.reviewWindow.close',
      'main.reviewWindow.navigate',
      'main.reviewWindow.open',
      'main.reviewWindow.overlay',
      'main.reviewWindow.sync',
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

  it('gives the suite principles methods to WPs 11.2–11.4 (suite principles §9)', () => {
    const impl = (names: string[]) =>
      names.map((name) => ({ ...CORE_METHODS, ...MAIN_METHODS })[name as keyof typeof CORE_METHODS]?.impl);
    expect(impl(['egress.ledger', 'egress.export'])).toEqual(['11.2', '11.2']);
    expect(MAIN_METHODS['main.egress.ledger'].impl).toBe('11.2');
    expect(impl(['safety.effectivePolicy'])).toEqual(['11.3']);
    expect(
      impl([
        'app.openInEditor',
        'timeline.list',
        'timeline.export',
        'notifications.list',
        'notifications.markRead',
      ]),
    ).toEqual(['11.4', '11.4', '11.4', '11.4', '11.4']);
  });

  it('gives review Phase 2 to WPs 14.9–14.13 (review Phase 2 plan §6)', () => {
    const impl = (names: (keyof typeof CORE_METHODS)[]) => names.map((name) => CORE_METHODS[name].impl);
    expect(
      impl([
        'review.sessions.compare',
        'review.sessions.updateHead',
        'review.withdraw.preview',
        'review.withdraw.post',
      ]),
    ).toEqual(['14.9', '14.9', '14.9', '14.9']);
    expect(
      impl([
        'review.evidence.add',
        'review.evidence.list',
        'review.evidence.get',
        'review.evidence.remove',
        'review.evidence.export',
      ]),
    ).toEqual(['14.10', '14.10', '14.10', '14.10', '14.10']);
    expect(impl(['review.preflight', 'review.approvals.forCommit', 'review.pulls.toTest'])).toEqual([
      '14.11',
      '14.12',
      '14.13',
    ]);
  });

  it('gives review Phase 3 to WPs 14.15, 14.16 and 14.17 (review Phase 3 plan §6)', () => {
    const names = Object.keys(CORE_METHODS) as (keyof typeof CORE_METHODS)[];
    const impl = (prefix: string) =>
      new Set(names.filter((name) => name.startsWith(prefix)).map((name) => CORE_METHODS[name].impl));
    expect(impl('review.browser.')).toEqual(new Set(['14.15', '14.16']));
    expect([CORE_METHODS['review.browser.personas'].impl, CORE_METHODS['review.browser.sync'].impl]).toEqual([
      '14.16',
      '14.16',
    ]);
    expect(impl('review.captures.')).toEqual(new Set(['14.15']));
    expect(impl('review.explore.')).toEqual(new Set(['14.17']));
    expect(impl('review.notes.')).toEqual(new Set(['14.17']));
  });

  it('asks main to confirm a pre-connect command, owned by WP 10.5 (database 1.x §7, amendment 2)', () => {
    const confirm = MAIN_METHODS['main.confirmCommand'];
    expect(confirm.impl).toBe('10.5');
    const params = {
      windowId: 'w1',
      connectionName: 'shop-prod',
      destination: 'app@db.example.com:5432/shop',
      program: '/opt/homebrew/bin/aws',
      args: ['rds', 'generate-db-auth-token', '--hostname', 'db.example.com'],
      env: { AWS_PROFILE: 'prod' },
      cwd: '/Users/me',
    };
    expect(confirm.params.parse(params)).toEqual(params);
    expect(confirm.params.safeParse({ ...params, windowId: null }).success).toBe(true);
    for (const patch of [
      { windowId: undefined },
      { connectionName: 'x'.repeat(201) },
      { destination: 'x'.repeat(1_001) },
      { args: Array.from({ length: 65 }, () => 'x') },
      { cwd: null },
      { program: undefined },
    ])
      expect(confirm.params.safeParse({ ...params, ...patch }).success, JSON.stringify(patch)).toBe(false);
    expect(confirm.result.parse({ confirmed: true })).toEqual({ confirmed: true });
    expect(confirm.result.safeParse({}).success).toBe(false);
  });

  it('asks main to confirm a configured program before its first run (ROB-121)', () => {
    const confirm = MAIN_METHODS['main.confirmProgram'];
    expect(confirm.impl).toBe('10.5');
    const params = {
      windowId: 'w1',
      use: 'dumpTool',
      name: 'pg_dump',
      program: '/opt/homebrew/bin/pg_dump',
      args: [],
    };
    expect(confirm.params.parse(params)).toEqual(params);
    for (const use of ['restoreTool', 'php', 'editor', 'ssmPlugin', 'awsCli', 'kubectl', 'azCli'])
      expect(confirm.params.safeParse({ ...params, use }).success, use).toBe(true);
    expect(confirm.params.safeParse({ ...params, windowId: null }).success).toBe(true);
    expect(
      confirm.params.safeParse({ ...params, use: 'editor', name: '', args: ['code -g {file}:{line}'] })
        .success,
    ).toBe(true);
    for (const patch of [
      { windowId: undefined },
      { use: 'preConnect' },
      { name: 'x'.repeat(101) },
      { program: undefined },
      { args: Array.from({ length: 41 }, () => 'x') },
    ])
      expect(confirm.params.safeParse({ ...params, ...patch }).success, JSON.stringify(patch)).toBe(false);
    expect(confirm.result.parse({ confirmed: false })).toEqual({ confirmed: false });
    expect(confirm.result.safeParse({}).success).toBe(false);
    // Review of #147: a deploy recipe names its commands, the Project environment and the Server; nothing else does.
    // Review of #154: and what the server fetches and checks, null when it fetches or checks nothing.
    const recipe = {
      project: 'shop',
      environment: 'Production',
      server: 'web-1',
      repository: 'git@github.com:acme/shop.git',
      healthCheckUrl: 'https://shop.example.com/up',
      commands: ['composer install'],
    };
    const deploy = { ...params, use: 'deployRecipe', name: '', program: '/var/www/shop', recipe };
    expect(confirm.params.safeParse(deploy).success).toBe(true);
    expect(confirm.params.safeParse({ ...deploy, recipe: undefined }).success).toBe(false);
    expect(confirm.params.safeParse({ ...params, recipe }).success).toBe(false);
    for (const key of ['repository', 'healthCheckUrl'] as const) {
      const { [key]: _omitted, ...without } = recipe;
      void _omitted;
      expect(confirm.params.safeParse({ ...deploy, recipe: without }).success, key).toBe(false);
    }
    // Fetched code runs too: a recipe with no command line is still approved, unless it fetches nothing.
    const fetchOnly = { ...recipe, commands: [], healthCheckUrl: null };
    expect(confirm.params.safeParse({ ...deploy, recipe: fetchOnly }).success).toBe(true);
    expect(confirm.params.safeParse({ ...deploy, recipe: { ...fetchOnly, repository: null } }).success).toBe(
      false,
    );
    // Local sites design D8 (WP 13.6): a Project's branch recipe, its command lines as args, in its folder.
    const site = {
      ...params,
      use: 'siteCommand',
      name: 'shop',
      program: '/Users/me/Code/shop',
      args: ["'{php}' artisan storage:link", "'{pm}' run build"],
    };
    expect(confirm.params.safeParse(site).success).toBe(true);
    expect(confirm.params.safeParse({ ...site, recipe }).success).toBe(false);
    // 2.37.0 (02 §5.an): a main site's own recipe, run in its folder, worded apart from branch checkouts.
    expect(confirm.params.safeParse({ ...site, use: 'siteRecipe' }).success).toBe(true);
    expect(confirm.params.safeParse({ ...site, use: 'siteRecipe', recipe }).success).toBe(false);
  });

  it('reads, writes and stats SQL files, owned by WP 10.4 (database 1.x §6.2)', () => {
    const names = ['sqlFiles.read', 'sqlFiles.write', 'sqlFiles.stat'] as const;
    expect(names.map((name) => CORE_METHODS[name].impl)).toEqual(['10.4', '10.4', '10.4']);
    const path = '/Users/me/queries/orders.sql';
    const read = CORE_METHODS['sqlFiles.read'].params;
    expect(read.parse({ path })).toEqual({ path });
    expect(read.safeParse({ path: '' }).success).toBe(false);
    const write = CORE_METHODS['sqlFiles.write'].params;
    const params = {
      path,
      text: 'select 1;\n',
      encoding: 'utf8',
      eol: 'lf',
      expect: { hash: 'f'.repeat(64) },
    };
    expect(write.parse(params)).toEqual(params);
    for (const patch of [
      { expect: 'maybe' },
      { expect: undefined },
      { encoding: 'latin1' },
      { eol: 'cr' },
      { path: '' },
      { text: undefined },
    ])
      expect(write.safeParse({ ...params, ...patch }).success, JSON.stringify(patch)).toBe(false);
    const stat = CORE_METHODS['sqlFiles.stat'].params;
    const paths = (count: number) => Array.from({ length: count }, (_, i) => `/q/${i}.sql`);
    expect(stat.safeParse({ paths: paths(100) }).success).toBe(true);
    expect(stat.safeParse({ paths: paths(101) }).success).toBe(false);
    expect(stat.safeParse({ paths: [''] }).success).toBe(false);
    expect(CORE_METHODS['sqlFiles.stat'].result.safeParse([{ path, exists: false }]).success).toBe(true);
  });

  it('forgets the files the user chose except the ones kept (ROB-89)', () => {
    const forget = CORE_METHODS['sqlFiles.forget'];
    expect(forget.impl).toBe('10.4');
    const paths = (count: number) => Array.from({ length: count }, (_, i) => `/q/${i}.sql`);
    expect(forget.params.parse({ keep: [] })).toEqual({ keep: [] });
    expect(forget.params.safeParse({ keep: paths(SQL_FILE_FORGET_KEEP_MAX) }).success).toBe(true);
    expect(forget.params.safeParse({ keep: paths(SQL_FILE_FORGET_KEEP_MAX + 1) }).success).toBe(false);
    expect(forget.params.safeParse({ keep: [''] }).success).toBe(false);
    expect(forget.params.safeParse({}).success).toBe(false);
    expect(SQL_FILE_INVALID_REASONS).toContain('notChosen');
  });

  it('takes a Project environment or a bare tag for the effective policy', () => {
    const params = CORE_METHODS['safety.effectivePolicy'].params;
    expect(params.safeParse({ projectId: 'p1', environmentKey: 'production' }).success).toBe(true);
    expect(params.safeParse({ tag: 'staging' }).success).toBe(true);
    expect(params.safeParse({ tag: 'prod' }).success).toBe(false);
    expect(params.safeParse({ projectId: 'p1' }).success).toBe(false);
    expect(params.safeParse({ projectId: 'p1', environmentKey: 'production', tag: 'staging' }).success).toBe(
      false,
    );
    expect(params.safeParse({ projectId: 'p1', environmentKey: 'Prod' }).success).toBe(false);
  });

  it('pages the timeline with defaults and caps the page at 500', () => {
    const list = CORE_METHODS['timeline.list'].params;
    expect(list.parse({ projectId: 'p1' })).toEqual({
      projectId: 'p1',
      filter: {},
      cursor: null,
      limit: 100,
    });
    expect(list.safeParse({ projectId: 'p1', limit: 500 }).success).toBe(true);
    expect(list.safeParse({ projectId: 'p1', limit: 501 }).success).toBe(false);
    expect(list.safeParse({ projectId: 'p1', limit: 0 }).success).toBe(false);
    const exportParams = CORE_METHODS['timeline.export'].params;
    expect(exportParams.parse({ projectId: 'p1', format: 'json', filePath: '/tmp/t.json' })).toMatchObject({
      filter: {},
    });
    expect(exportParams.safeParse({ projectId: 'p1', format: 'csv', filePath: '/tmp/t.csv' }).success).toBe(
      false,
    );
    expect(exportParams.safeParse({ projectId: 'p1', format: 'json', filePath: '' }).success).toBe(false);
  });

  it('opens a file in the editor at a 1-based line and column', () => {
    const open = CORE_METHODS['app.openInEditor'].params;
    expect(open.safeParse({ path: 'app/User.php', line: 3, column: 1, projectId: 'p1' }).success).toBe(true);
    expect(open.safeParse({ path: '' }).success).toBe(false);
    expect(open.safeParse({ path: 'a', line: 0 }).success).toBe(false);
    expect(open.safeParse({ path: 'a', shell: 'rm -rf /' }).success).toBe(false);
  });

  it('marks all notifications read without ids', () => {
    const markRead = CORE_METHODS['notifications.markRead'].params;
    expect(markRead.parse({})).toEqual({});
    expect(markRead.parse({ ids: ['n1'] })).toEqual({ ids: ['n1'] });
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
      | 'timeline.appended'
      | 'notification.posted'
      | 'sites.changed'
      | 'sites.state'
      | 'sites.managed.progress'
      | 'sites.system.changed'
      | 'sites.native.changed'
      | 'accounts.changed'
      | 'review.sessions.changed'
      | 'review.findings.changed'
      | 'deploy.run.changed'
      | 'deploy.job.changed'
      | 'deploy.provision.changed'
      | 'deploy.smoke.changed'
      | 'monitor.server.changed'
      | 'monitor.errors.changed'
      | 'monitor.alert.changed'
      | 'monitor.scan.changed'
      | 'monitor.reboot.changed'
      | 'capture.requests.added'
      | 'snapshots.changed'
      | 'mcp.changed'
      | 'mcp.activity'
      | 'ai.changed'
      | 'sync.changed'
      | 'connections.changed'
      | 'savedQueries.changed'
      | 'connections.proposals.changed'
      | 'plugins.changed'
      | 'plugins.progress'
    >();
    expectTypeOf<SettingKey>().toEqualTypeOf<keyof Settings>();
  });
});

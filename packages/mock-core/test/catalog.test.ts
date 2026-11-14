import { CORE_METHODS, type CoreMethodName } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { collectMockHandlers, loadMockHandlers } from '../src/runtime/core';
import { defineMockHandlers } from '../src/runtime/define';

// One mock handler file per namespace (WP 0.2 item 7), named as the later WPs' "May touch" lists expect.
function expectedFile(method: string): string {
  if (method.startsWith('code.')) return `applets/code/handlers/${codeFile(method)}`;
  if (method.startsWith('sites.')) return `applets/sites/handlers/${sitesFile(method)}`;
  if (method.startsWith('review.')) return `applets/review/handlers/${reviewFile(method)}`;
  if (method.startsWith('deploy.')) return `applets/deploy/handlers/${deployFile(method)}`;
  if (method.startsWith('monitor.')) return `applets/monitor/handlers/${monitorFile(method)}`;
  if (method.startsWith('drafts.') || method.startsWith('uiState.')) return 'workspace.ts';
  return `${method.split('.')[0] ?? ''}.ts`;
}

// Run-code design §5: the same files as the core's.
function codeFile(method: string): string {
  if (method.startsWith('code.scratchpads.')) return 'scratchpads.ts';
  if (method.startsWith('code.environments.')) return 'environments.ts';
  if (method === 'code.run' || method === 'code.cancel' || method === 'code.apply') return 'run.ts';
  // Query-lens design §7.
  if (method === 'code.lint') return 'lint.ts';
  if (method.startsWith('code.queries.')) return 'queries.ts';
  if (method.startsWith('code.history.') || method === 'code.exportMarkdown') return 'history.ts';
  return 'detect.ts'; // code.detect, code.classNames, code.runtimes
}

// Local sites design §4.1: the same files as the core's.
function sitesFile(method: string): string {
  if (['sites.start', 'sites.restart', 'sites.stop'].includes(method)) return 'run.ts';
  if (method.startsWith('sites.logs.')) return 'logs.ts';
  if (method.startsWith('sites.branches.')) return 'branches.ts';
  if (method.startsWith('sites.images.')) return 'images.ts';
  if (method.startsWith('sites.recipe.')) return 'recipe.ts';
  if (method.startsWith('sites.services.')) return 'services.ts';
  if (method.startsWith('sites.managed.')) return 'managed.ts';
  if (method.startsWith('sites.system.')) return 'system.ts';
  if (method.startsWith('sites.native.')) return 'native.ts';
  if (method.startsWith('sites.shares.')) return 'shares.ts';
  if (method === 'sites.parity') return 'parity.ts';
  return 'sites.ts';
}

// Review design §3.6 and review Phase 2 plan §6: the same files as the core's.
function reviewFile(method: string): string {
  if (method.startsWith('review.repositories.')) return 'repositories.ts';
  if (method.startsWith('review.pulls.') || method.startsWith('review.checklists.')) return 'pulls.ts';
  if (method.startsWith('review.sessions.')) return 'sessions.ts';
  if (method.startsWith('review.withdraw.')) return 'withdraw.ts';
  if (method.startsWith('review.evidence.')) return 'evidence.ts';
  if (method === 'review.preflight') return 'preflight.ts';
  if (method.startsWith('review.approvals.')) return 'approvals.ts';
  // Review Phase 3 plan §6.3 and §6.4.
  if (method.startsWith('review.explore.') || method.startsWith('review.notes.')) return 'explore.ts';
  if (method.startsWith('review.browser.') || method.startsWith('review.captures.')) return 'browser.ts';
  // WP 14.14a (2.35.0): findings.
  if (method.startsWith('review.findings.')) return 'findings.ts';
  // Phase 3 plan §3.2.4 (2.71.0): steps suggested by AI.
  if (method.startsWith('review.steps.')) return 'steps.ts';
  // Phase 3 plan §3.5 (2.74.0): a pull request's image, in the core's file (core/test/handlers.test.ts).
  if (method.startsWith('review.images.')) return 'images.ts';
  return 'submit.ts';
}

// Monitor applet design §4.13 (WPs 16.1 and 16.9): the same files as the core's.
const MONITOR_FILES: Record<string, string> = {
  rules: 'alerts.ts',
  inventory: 'scans.ts',
  feeds: 'vulns.ts',
  certificates: 'hardening.ts',
  channels: 'watcher.ts',
};

function monitorFile(method: string): string {
  const ns = method.split('.')[1] ?? '';
  return MONITOR_FILES[ns] ?? `${ns}.ts`;
}

// Deploy applet design §3.8 and deploy Phase 2 plan §5: the same files as the core's.
function deployFile(method: string): string {
  if (method.startsWith('deploy.recipe.')) return 'recipe.ts';
  if (method.startsWith('deploy.servers.')) return 'servers.ts';
  if (method.startsWith('deploy.changes.')) return 'changes.ts';
  if (method.startsWith('deploy.jobs.')) return 'jobs.ts';
  if (method.startsWith('deploy.env.')) return 'env.ts';
  if (method.startsWith('deploy.repoKey.')) return 'repo-key.ts';
  if (method.startsWith('deploy.provision.')) return 'provision.ts';
  // Deploy Phase 4 plan §5.2 (2.36.0).
  for (const ns of ['smoke', 'logs', 'audit', 'backups', 'heartbeats', 'ci'])
    if (method.startsWith(`deploy.${ns}.`)) return `${ns}.ts`;
  const targets = ['deploy.targets.list', 'deploy.inspect', 'deploy.releases.list', 'deploy.lock.break'];
  return targets.includes(method) ? 'targets.ts' : 'runs.ts';
}

describe('mock handler discovery', () => {
  const handlers = collectMockHandlers(loadMockHandlers());
  const modules = loadMockHandlers();

  it('implements every method of spec 02 §5', () => {
    expect([...handlers.keys()].sort()).toEqual((Object.keys(CORE_METHODS) as CoreMethodName[]).sort());
  });

  it('puts each method in its namespace file', () => {
    for (const [path, module] of Object.entries(modules))
      for (const method of Object.keys(module.default ?? {}))
        expect(path.endsWith(`/${expectedFile(method)}`), method).toBe(true);
    expect(Object.keys(modules).some((path) => path.endsWith('/console.ts'))).toBe(true);
  });

  it('throws when an applet folder registers another namespace', () => {
    const one = { default: defineMockHandlers({ 'drivers.list': () => [] }) };
    expect(() => collectMockHandlers({ '../applets/code/handlers/run.ts': one })).toThrow(
      /applets\/code\/handlers\/run\.ts registers drivers\.list; applet code registers only code\.\* methods/,
    );
    expect(() => collectMockHandlers({ '../applets/drivers/handlers/x.ts': one })).not.toThrow();
  });

  it('throws when two files register one method', () => {
    const one = { default: defineMockHandlers({ 'drivers.list': () => [] }) };
    expect(() => collectMockHandlers({ './a.ts': one, './b.ts': one })).toThrow(
      /drivers\.list is registered twice/,
    );
    expect(() => collectMockHandlers({ './c.ts': { default: { 'no.such': () => null } as never } })).toThrow(
      /unknown method/,
    );
  });
});

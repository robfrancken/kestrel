import { CORE_METHODS, type CoreMethodName } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { collectHandlers, loadHandlerModules, pendingHandlers } from '../src/server/handlers';

// Spec 02 §6.4: which file owns each method. Derived from the spec's table, not from the handler files.
function specFile(method: string): string {
  if (method.startsWith('code.')) return `applets/code/handlers/${codeFile(method)}`;
  if (method.startsWith('sites.')) return `applets/sites/handlers/${sitesFile(method)}`;
  if (method.startsWith('review.')) return `applets/review/handlers/${reviewFile(method)}`;
  if (method.startsWith('deploy.')) return `applets/deploy/handlers/${deployFile(method)}`;
  if (method.startsWith('monitor.')) return `applets/monitor/handlers/${monitorFile(method)}`;
  if (method.startsWith('connections.external.')) return 'connections.external.ts';
  // B7 (2.71.0): a connection form filled from a site's `.env`.
  if (method === 'connections.fromEnv') return 'connections.env.ts';
  // 2.84.0: the connections agents proposed over MCP.
  if (method.startsWith('connections.proposals.')) return 'connections.proposals.ts';
  // WP 5.19 (2.45.0): each picker's file belongs to the PR that implements it (tools, AWS, Kubernetes).
  if (method === 'connections.cloud.tools') return 'connections.cloud-tools.ts';
  if (method === 'connections.cloud.awsProfiles') return 'connections.cloud-aws.ts';
  if (method.startsWith('connections.cloud.kube')) return 'connections.cloud-kube.ts';
  if (['connections.test', 'connections.open', 'connections.close', 'connections.state'].includes(method))
    return 'connections.runtime.ts';
  if (method.startsWith('connections.')) return 'connections.store.ts';
  if (method.startsWith('drafts.') || method.startsWith('uiState.')) return 'workspace.ts';
  return `${method.split('.')[0] ?? ''}.ts`;
}

// Run-code design §5: the code applet's handler files.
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

// Local sites design §4.1: the sites applet's handler files.
function sitesFile(method: string): string {
  if (['sites.start', 'sites.restart', 'sites.stop'].includes(method)) return 'run.ts';
  if (method.startsWith('sites.logs.')) return 'logs.ts';
  if (method.startsWith('sites.branches.')) return 'branches.ts';
  if (method.startsWith('sites.images.')) return 'images.ts';
  if (method.startsWith('sites.recipe.')) return 'recipe.ts';
  if (method.startsWith('sites.services.')) return 'services.ts';
  // Phase 3 plan §6 (2.32.0)
  if (method.startsWith('sites.managed.')) return 'managed.ts';
  if (method.startsWith('sites.system.')) return 'system.ts';
  if (method.startsWith('sites.native.')) return 'native.ts';
  if (method.startsWith('sites.shares.')) return 'shares.ts';
  if (method === 'sites.parity') return 'parity.ts';
  return 'sites.ts';
}

// Review design §3.6, review Phase 2 plan §6 and review Phase 3 plan §6: the review applet's handler files.
function reviewFile(method: string): string {
  if (method.startsWith('review.browser.')) return 'browser.ts';
  if (method.startsWith('review.captures.')) return 'captures.ts';
  if (method.startsWith('review.explore.')) return 'explore.ts';
  if (method.startsWith('review.notes.')) return 'notes.ts';
  if (method.startsWith('review.findings.')) return 'findings.ts';
  if (method.startsWith('review.repositories.')) return 'repositories.ts';
  if (method.startsWith('review.pulls.') || method.startsWith('review.checklists.')) return 'pulls.ts';
  if (method.startsWith('review.sessions.')) return 'sessions.ts';
  if (method.startsWith('review.withdraw.')) return 'withdraw.ts';
  if (method.startsWith('review.evidence.')) return 'evidence.ts';
  if (method === 'review.preflight') return 'preflight.ts';
  if (method.startsWith('review.approvals.')) return 'approvals.ts';
  if (method.startsWith('review.steps.')) return 'steps.ts';
  if (method.startsWith('review.images.')) return 'images.ts';
  return 'submit.ts';
}

// Monitor applet design §4.13 (WP 16.1): a file per sub-namespace; alerts.ts holds the rules' switches too. Phase 2
// (WP 16.9, 2.59.0): a file per building WP, 16.10's scans.ts, 16.11's vulns.ts, 16.12's eol.ts and 16.13's
// hardening.ts. Phase 3 (WP 16.17, 2.61.0): reboot.ts and restart.ts, and watcher.ts with the channels.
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

// Deploy applet design §3.8 and deploy Phase 2 plan §5: the deploy applet's handler files.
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
  if (['deploy.targets.list', 'deploy.inspect', 'deploy.releases.list', 'deploy.lock.break'].includes(method))
    return 'targets.ts';
  return 'runs.ts';
}

describe('handler discovery', () => {
  const handlers = collectHandlers(loadHandlerModules());

  it('registers every catalog method exactly once, in the file spec 02 §6.4 assigns', () => {
    const methods = Object.keys(CORE_METHODS) as CoreMethodName[];
    expect([...handlers.keys()].sort()).toEqual([...methods].sort());
    for (const method of methods) expect(handlers.get(method)?.file, method).toBe(specFile(method));
  });

  it("finds the 23 handler files of spec 02 §6.4, the 2 of suite integration design §4, themes.ts, the code applet's 7, the 3 of suite principles §3–§7, sqlFiles.ts (database 1.x §6.2), WP 4.1's 4 stubs, the sites applet's 12 (images.ts, 2.73.0), accounts.ts, the review applet's 15 (findings.ts, 2.35.0; steps.ts, 2.71.0; images.ts, 2.74.0), the deploy applet's 15 (6 of them deploy Phase 4's, 2.36.0), WP 5.13's snippets.ts, WP 5.8's diagram.ts, WP 5.15's chart.ts, capture.ts and snapshots.ts (2.34.0), mcp.ts (WP 5.18, 2.39.0), ai.ts (WPs 5.16 and 5.17, 2.42.0), WP 5.19's 3 cloud files (2.45.0) and sync.ts (WP 5.20, 2.47.0) and plugins.ts (WP 5.2, 2.48.0), and the monitor applet's 15 (WPs 16.1, 16.9 and 16.17, 2.58.0, 2.59.0 and 2.61.0, and sites.ts, 2.64.0), and connections.env.ts (B7, 2.72.0), and connections.proposals.ts (2.84.0)", () => {
    expect(new Set([...handlers.values()].map((h) => h.file)).size).toBe(113);
  });

  it('throws when two files register the same method, naming both', () => {
    const one = { default: pendingHandlers('1.7', ['settings.get']) };
    expect(() => collectHandlers({ './handlers/a.ts': one, './handlers/b.ts': one })).toThrow(
      /settings\.get is registered twice: in a\.ts and b\.ts/,
    );
  });

  it('throws for an unknown method and for a file without a default export', () => {
    expect(() => collectHandlers({ './x.ts': { default: { 'nope.method': () => null } as never } })).toThrow(
      /unknown method nope\.method/,
    );
    expect(() => collectHandlers({ './y.ts': {} })).toThrow(/y\.ts has no default export/);
  });

  it('finds applet handler files only for the code, sites, review, deploy and monitor applets: the database applet is grandfathered in src/handlers/', () => {
    const applets = Object.keys(loadHandlerModules()).filter((path) => !path.startsWith('../handlers/'));
    expect(
      applets.every((path) => /^\.\.\/applets\/(?:code|sites|review|deploy|monitor)\/handlers\//.test(path)),
    ).toBe(true);
    expect(applets).toHaveLength(64);
  });

  it('accepts an applet folder registering its own namespace, and names the file with its applet', () => {
    const one = { default: pendingHandlers('1.7', ['settings.get']) };
    expect(() =>
      collectHandlers({ './applets/settings/handlers/a.ts': one, './handlers/b.ts': one }),
    ).toThrow(/settings\.get is registered twice: in applets\/settings\/handlers\/a\.ts and b\.ts/);
  });

  it('throws when an applet folder registers another namespace', () => {
    const one = { default: pendingHandlers('1.7', ['settings.get']) };
    expect(() => collectHandlers({ '../applets/code/handlers/run.ts': one })).toThrow(
      /applets\/code\/handlers\/run\.ts registers settings\.get; applet code registers only code\.\* methods/,
    );
  });

  it('makes pending handlers reject UNSUPPORTED, naming the method and the WP', async () => {
    const stub = pendingHandlers('2.5', ['jobs.list'])['jobs.list'];
    await expect(Promise.resolve().then(() => stub?.(undefined, {} as never))).rejects.toMatchObject({
      code: 'UNSUPPORTED',
      message: 'jobs.list is not implemented yet (WP 2.5)',
    });
  });
});

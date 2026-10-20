import { CORE_METHODS, type CoreMethodName } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { collectHandlers, loadHandlerModules, pendingHandlers } from '../src/server/handlers';

// Spec 02 §6.4: which file owns each method. Derived from the spec's table, not from the handler files.
function specFile(method: string): string {
  if (method.startsWith('code.')) return `applets/code/handlers/${codeFile(method)}`;
  if (method.startsWith('sites.')) return `applets/sites/handlers/${sitesFile(method)}`;
  if (method.startsWith('review.')) return `applets/review/handlers/${reviewFile(method)}`;
  if (method.startsWith('deploy.')) return `applets/deploy/handlers/${deployFile(method)}`;
  if (method.startsWith('connections.external.')) return 'connections.external.ts';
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
  return 'detect.ts'; // code.detect, code.classNames
}

// Local sites design §4.1: the sites applet's handler files.
function sitesFile(method: string): string {
  if (['sites.start', 'sites.restart', 'sites.stop'].includes(method)) return 'run.ts';
  if (method.startsWith('sites.logs.')) return 'logs.ts';
  if (method.startsWith('sites.branches.')) return 'branches.ts';
  return 'sites.ts';
}

// Review design §3.6: the review applet's handler files.
function reviewFile(method: string): string {
  if (method.startsWith('review.repositories.')) return 'repositories.ts';
  if (method.startsWith('review.pulls.') || method.startsWith('review.checklists.')) return 'pulls.ts';
  if (method.startsWith('review.sessions.')) return 'sessions.ts';
  return 'submit.ts';
}

// Deploy applet design §3.8: the deploy applet's handler files.
function deployFile(method: string): string {
  if (method.startsWith('deploy.recipe.')) return 'recipe.ts';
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

  it("finds the 23 handler files of spec 02 §6.4, the 2 of suite integration design §4, themes.ts, the code applet's 7, the 3 of suite principles §3–§7, sqlFiles.ts (database 1.x §6.2), WP 4.1's 4 stubs, the sites applet's 4, accounts.ts, the review applet's 4 and the deploy applet's 3", () => {
    expect(new Set([...handlers.values()].map((h) => h.file)).size).toBe(53);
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

  it('finds applet handler files only for the code, sites, review and deploy applets: the database applet is grandfathered in src/handlers/', () => {
    const applets = Object.keys(loadHandlerModules()).filter((path) => !path.startsWith('../handlers/'));
    expect(
      applets.every((path) => /^\.\.\/applets\/(?:code|sites|review|deploy)\/handlers\//.test(path)),
    ).toBe(true);
    expect(applets).toHaveLength(18);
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

  it('answers sites.* UNSUPPORTED until WP 13.3 (run branch: WP 13.7) builds them: a v1 core fails closed', async () => {
    for (const [method, { handler }] of handlers) {
      if (!method.startsWith('sites.')) continue;
      const wp = method.startsWith('sites.branches.') ? '13.7' : '13.3';
      await expect(
        Promise.resolve().then(() => handler(undefined as never, {} as never)),
        method,
      ).rejects.toMatchObject({
        code: 'UNSUPPORTED',
        message: `${method} is not implemented yet (WP ${wp})`,
      });
    }
  });

  it('answers accounts.* (WP 14.2) and review.* (WP 14.3) UNSUPPORTED until they are built: a v1 core fails closed', async () => {
    for (const [method, { handler }] of handlers) {
      const wp = method.startsWith('accounts.') ? '14.2' : method.startsWith('review.') ? '14.3' : null;
      if (wp === null) continue;
      await expect(
        Promise.resolve().then(() => handler(undefined as never, {} as never)),
        method,
      ).rejects.toMatchObject({
        code: 'UNSUPPORTED',
        message: `${method} is not implemented yet (WP ${wp})`,
      });
    }
  });

  it('answers deploy.* UNSUPPORTED until WP 15.3 builds them: a core without them fails closed', async () => {
    for (const [method, { handler }] of handlers) {
      if (!method.startsWith('deploy.')) continue;
      await expect(
        Promise.resolve().then(() => handler(undefined as never, {} as never)),
        method,
      ).rejects.toMatchObject({ code: 'UNSUPPORTED', message: `${method} is not implemented yet (WP 15.3)` });
    }
  });

  it("answers WP 4.1's methods UNSUPPORTED until WPs 5.9–5.12 build them", async () => {
    const owners: Record<string, string> = { explain: '5.9', activity: '5.10', users: '5.11', diff: '5.12' };
    for (const [method, { handler }] of handlers) {
      const namespace = method.split('.')[0] ?? '';
      if (!(namespace in owners)) continue;
      const wp = method === 'explain.running' ? '5.10' : owners[namespace];
      await expect(
        Promise.resolve().then(() => handler(undefined as never, {} as never)),
        method,
      ).rejects.toMatchObject({
        code: 'UNSUPPORTED',
        message: `${method} is not implemented yet (WP ${wp})`,
      });
    }
  });
});

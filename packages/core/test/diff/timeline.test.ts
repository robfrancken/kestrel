import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import diff from '#core/handlers/diff';
import type { HandlerContext } from '#core/server/handlers';
import { grantProjectFolder, windowA } from '../runtime/fakes';
import { nonTransactional, setupScopes, type ScopesSetup } from './fake-scopes';

// An applied schema diff on a protected Project environment goes to that Project's timeline (suite principles §6),
// as a structure change: one entry per linked protected environment, none for the others.

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A Project whose local and production environments link the fake connection; production is protected. */
async function linked(setup: ScopesSetup) {
  const root = mkdtempSync(path.join(tmpdir(), 'suite-diff-timeline-'));
  dirs.push(root);
  grantProjectFolder(setup.store, root);
  const project = await setup.internals.projects.create({ rootPath: root, name: 'shop' });
  await setup.internals.projects.update(project.id, {
    environments: [
      { key: 'local', name: 'Local', tag: 'local' },
      { key: 'production', name: 'Production', tag: 'production' },
    ],
  });
  for (const environmentKey of ['local', 'production'])
    await setup.internals.projects.link({
      projectId: project.id,
      environmentKey,
      applet: 'database',
      kind: 'connection',
      targetId: 'conn-1',
    });
  return () => setup.internals.timeline.list(project.id, {}, null, 100).events;
}

/** Applies the table items through the handler, confirming once when the gate asks. */
async function applyTables(setup: ScopesSetup) {
  const compared = await setup.compare();
  const selection = compared.items.filter((i) => i.kind !== 'view').map((i) => i.id);
  const ctx = {
    signal: new AbortController().signal,
    origin: windowA,
    services: setup.services,
  } satisfies HandlerContext;
  const apply = (confirmationToken?: string) =>
    diff['diff.apply']?.({ diffId: compared.diffId, selection, confirmationToken }, ctx);
  // A protected environment may ask first.
  const result = await apply();
  return result && 'token' in result ? apply(result.token) : result;
}

describe('schema diffs on the timeline', () => {
  it('records one entry for each protected environment the target is linked to', async () => {
    const setup = await setupScopes();
    const timeline = await linked(setup);
    expect(await applyTables(setup)).toEqual({ status: 'done', executed: 2 });
    expect(timeline()).toEqual([
      expect.objectContaining({
        environmentKey: 'production',
        applet: 'database',
        kind: 'structureChange',
        outcome: 'ok',
        summary: 'Applied a schema diff: 3 changes, none destructive (2 statements)',
        targetRef: 'conn-1',
        data: {
          scope: { database: setup.database, schema: 'public' },
          changes: 3,
          destructive: 0,
          statements: 2,
        },
      }),
    ]);
  });

  it('records a diff that stopped part-way without transactional DDL, with what stayed applied', async () => {
    const setup = await setupScopes({ descriptor: nonTransactional });
    const timeline = await linked(setup);
    let seen = 0;
    setup.fake.server.failures.execute = (sql) =>
      /^(ALTER|CREATE)/.test(sql) && ++seen === 2
        ? { code: 'QUERY_ERROR', message: 'boom', retryable: false }
        : null;
    await expect(applyTables(setup)).rejects.toMatchObject({ data: { executedStatements: 1 } });
    expect(timeline()).toEqual([
      expect.objectContaining({
        environmentKey: 'production',
        outcome: 'failed',
        summary: 'A schema diff stopped part-way: 1 statement stayed applied',
        data: {
          scope: { database: setup.database, schema: 'public' },
          changes: 3,
          destructive: 0,
          statements: 1,
        },
      }),
    ]);
  });
});

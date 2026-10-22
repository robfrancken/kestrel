import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import diff from '#core/handlers/diff';
import type { HandlerContext } from '#core/server/handlers';
import { grantProjectFolder, windowA } from '../runtime/fakes';
import { setupScopes } from './fake-scopes';

// An applied schema diff on a protected Project environment goes to that Project's timeline (suite principles §6),
// as a structure change: one entry per linked protected environment, none for the others.

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('schema diffs on the timeline', () => {
  it('records one entry for each protected environment the target is linked to', async () => {
    const setup = await setupScopes();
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
    let result = await apply();
    if (result && 'token' in result) result = await apply(result.token);
    expect(result).toEqual({ status: 'done', executed: 2 });
    const events = setup.internals.timeline.list(project.id, {}, null, 100).events;
    expect(events).toEqual([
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
});

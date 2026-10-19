import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { StructureOperation } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import structure from '#core/handlers/structure';
import type { HandlerContext } from '#core/server/handlers';
import { silentLogger } from '#core/server/logger';
import type { CoreServices } from '#core/services';
import { grantProjectFolder, windowA } from '../runtime/fakes';
import { ddl, peopleTable, setupData } from '../schema/setup';

// Structure changes the database applet applies on a protected Project environment go to that Project's timeline
// (suite principles §6): one entry per linked environment that is protected, none for the others.

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const LOCAL = { key: 'local', name: 'Local', tag: 'local' as const };
const PRODUCTION = { key: 'production', name: 'Production', tag: 'production' as const };

const createFriends: StructureOperation = {
  kind: 'createTable',
  table: { ...peopleTable(), name: 'friends' },
};

async function setup() {
  const data = await setupData();
  await data.behindTheBack(...ddl({ kind: 'createTable', table: peopleTable() }));
  const root = mkdtempSync(path.join(tmpdir(), 'suite-structure-timeline-'));
  dirs.push(root);
  grantProjectFolder(data.store, root);
  const project = await data.internals.projects.create({ rootPath: root, name: 'shop' });
  await data.internals.projects.update(project.id, { environments: [LOCAL, PRODUCTION] });
  const ctx = {
    signal: new AbortController().signal,
    origin: windowA,
    services: {
      ...data.runtime,
      store: data.store,
      events: data.events,
      logger: silentLogger,
    } as unknown as CoreServices,
  } satisfies HandlerContext;
  const apply = (op: StructureOperation) =>
    structure['structure.apply']?.({ connectionId: 'conn-1', database: null, op }, ctx);
  const timeline = () => data.internals.timeline.list(project.id, {}, null, 100).events;
  return { ...data, project, apply, timeline };
}

describe('structure changes on the timeline', () => {
  it('records one entry for each protected environment the connection is linked to', async () => {
    const t = await setup();
    for (const environmentKey of ['local', 'production'])
      await t.internals.projects.link({
        projectId: t.project.id,
        environmentKey,
        applet: 'database',
        kind: 'connection',
        targetId: 'conn-1',
      });
    await expect(t.apply(createFriends)).resolves.toEqual({ status: 'applied', executed: 1 });
    expect(t.timeline()).toEqual([
      expect.objectContaining({
        projectId: t.project.id,
        environmentKey: 'production',
        applet: 'database',
        kind: 'structureChange',
        outcome: 'ok',
        summary: 'Created friends (1 statement)',
        targetRef: 'conn-1',
        actor: { kind: 'user' },
        data: {
          ref: { connectionId: 'conn-1', database: null, schema: 'public', name: 'friends', kind: 'table' },
          statements: 1,
        },
      }),
    ]);
  });

  it('records nothing for a connection without protected links', async () => {
    const t = await setup();
    await t.internals.projects.link({
      projectId: t.project.id,
      environmentKey: 'local',
      applet: 'database',
      kind: 'connection',
      targetId: 'conn-1',
    });
    await t.apply(createFriends);
    expect(t.timeline()).toEqual([]);
  });
});

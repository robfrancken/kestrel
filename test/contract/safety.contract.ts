import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { DEFAULT_SAFETY_LADDER, type ConnectionDraft, type SafetyLadder } from '@suite/contracts';
import { afterAll, expect } from 'vitest';

import { chosenFolder, contract } from './_harness';

// safety.* (spec 02 §5.15). Owner: WP 1.6. Classifying uses the driver's dialect (the built-in drivers' since WP 1.3).
// safety.effectivePolicy (suite principles §4, coordinator decision 2026-10-14): owner F3 (WP 11.3). The core needs a
// real folder for a Project; the mock takes any folder under the OS temp folder as an empty one.

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function folder(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-contract-safety-'));
  dirs.push(dir);
  return dir;
}

const draft = (extra: Partial<ConnectionDraft> = {}): ConnectionDraft => ({
  name: 'Safety',
  engine: 'sqlite',
  groupId: null,
  color: null,
  environment: 'development',
  safeMode: 'default',
  host: null,
  port: null,
  socketPath: null,
  database: null,
  user: null,
  file: '/tmp/safety.db',
  ssl: { mode: 'disable', caFile: null, certFile: null, keyFile: null },
  ssh: null,
  options: {},
  secretPolicy: {},
  ...extra,
});

contract('safety', ({ test }) => {
  test("reports the connection's own level", async ({ core }) => {
    const saved = await core.connections.save({ draft: draft({ safeMode: 'readOnly' }) });
    expect(await core.safety.level({ connectionId: saved.id })).toEqual({
      level: 'readOnly',
      source: 'connection',
    });
  });

  test("falls back to the environment's default level", async ({ core }) => {
    const saved = await core.connections.save({ draft: draft({ environment: 'production' }) });
    const settings = await core.settings.get();
    expect(await core.safety.level({ connectionId: saved.id })).toEqual({
      level: settings['safety.defaultLevels'].production,
      source: 'environmentDefault',
    });
  });

  test('answers NOT_FOUND for an unknown connection', async ({ core }) => {
    await expect(core.safety.level({ connectionId: 'no-such-connection' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(
      core.safety.classify({ connectionId: 'no-such-connection', sql: 'SELECT 1' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  test('splits and classifies a script with offsets in the text', async ({ core }) => {
    const saved = await core.connections.save({ draft: draft() });
    const { statements } = await core.safety.classify({
      connectionId: saved.id,
      sql: 'SELECT 1; DROP TABLE t',
    });
    expect(statements).toMatchObject([
      { index: 0, sql: 'SELECT 1', start: 0, end: 8, classification: { kind: 'read', destructive: false } },
      {
        index: 1,
        sql: 'DROP TABLE t',
        start: 10,
        end: 22,
        classification: { kind: 'ddl', destructive: true },
      },
    ]);
  });

  test('effectivePolicy of a bare tag is the default ladder', async ({ core }) => {
    const production = await core.safety.effectivePolicy({ tag: 'production' });
    expect(production).toMatchObject({
      tag: 'production',
      environment: null,
      rungs: { write: 'preview', destructive: 'typed', execute: 'confirm' },
      sources: { write: 'default', execute: 'default' },
      flags: { readOnlyByDefault: true },
      team: null,
      protected: true,
    });
    expect(await core.safety.effectivePolicy({ tag: 'local' })).toMatchObject({
      rungs: { execute: 'allow' },
      flags: { readOnlyByDefault: false },
      protected: false,
    });
  });

  test("effectivePolicy follows the user's safety.ladder", async ({ core }) => {
    const ladder = structuredClone(DEFAULT_SAFETY_LADDER) as SafetyLadder;
    ladder.local.execute = 'confirm';
    await core.settings.set({ key: 'safety.ladder', value: ladder });
    expect(await core.safety.effectivePolicy({ tag: 'local' })).toMatchObject({
      rungs: { execute: 'confirm' },
      sources: { execute: 'personal', write: 'default' },
      protected: true,
    });
  });

  test('effectivePolicy of a Project environment without a project file has no team floor', async ({
    core,
  }) => {
    const project = await core.projects.create({ rootPath: await chosenFolder(core, folder()) });
    const policy = await core.safety.effectivePolicy({ projectId: project.id, environmentKey: 'local' });
    expect(policy).toMatchObject({
      tag: 'local',
      environment: { projectId: project.id, key: 'local', name: 'Local' },
      team: null,
      protected: false,
    });
    expect(Object.values(policy.sources)).not.toContain('team');
  });

  test('effectivePolicy answers NOT_FOUND for an unknown Project or environment', async ({ core }) => {
    const project = await core.projects.create({ rootPath: await chosenFolder(core, folder()) });
    await expect(
      core.safety.effectivePolicy({ projectId: project.id, environmentKey: 'nope' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      core.safety.effectivePolicy({ projectId: 'no-such-project', environmentKey: 'local' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

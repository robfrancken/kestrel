import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { DEFAULT_SAFETY_LADDER, type SafetyLadder } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { migrateConfirmTags } from '../../src/runtime/migrate-confirm-tags';
import { createMemoryStore } from '../../src/store/memory';
import { createSqliteStore } from '../../src/store/sqlite';
import type { AppStore } from '../../src/store/types';

// Retiring protection.confirmTags (suite principles §4.2, F3 Review Focus 4): each tag in it gets at least `confirm` for
// execute, deploy and provision, once; stricter rungs stay; the setting itself is left as it is.

let dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
});

const sqlite = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-migrate-'));
  dirs.push(dir);
  const file = path.join(dir, 'suite.db');
  return { store: createSqliteStore(file), reopen: () => createSqliteStore(file) };
};

/** A memory store "restarts" as itself: closing it is a no-op here. */
const memory = () => {
  const store: AppStore = { ...createMemoryStore(), close: () => undefined };
  return { store, reopen: () => store };
};

const ladder = (store: AppStore): SafetyLadder => store.settings.get()['safety.ladder'];

describe.each([
  ['memory', memory],
  ['sqlite', sqlite],
])('migrateConfirmTags (%s store)', (_name, open) => {
  it('raises execute, deploy and provision to confirm for each tag, and leaves stricter rungs alone', () => {
    const { store } = open();
    const start = structuredClone(DEFAULT_SAFETY_LADDER) as SafetyLadder;
    start.staging.provision = 'block';
    store.settings.set('safety.ladder', start);
    store.settings.set('protection.confirmTags', ['staging', 'development']);
    expect(migrateConfirmTags(store)).toEqual({ changed: ['development'] });
    const after = ladder(store);
    expect(after.development).toEqual({
      ...DEFAULT_SAFETY_LADDER.development,
      execute: 'confirm',
      deploy: 'confirm',
    });
    expect(after.staging).toEqual({ ...DEFAULT_SAFETY_LADDER.staging, provision: 'block' });
    expect(after.local).toEqual(DEFAULT_SAFETY_LADDER.local);
    expect(store.settings.get()['protection.confirmTags']).toEqual(['staging', 'development']);
    store.close();
  });

  it('runs once: a rung set back to allow afterwards survives a restart', () => {
    const { store, reopen } = open();
    store.settings.set('protection.confirmTags', ['development']);
    migrateConfirmTags(store);
    const lowered = ladder(store);
    lowered.development.execute = 'allow';
    store.settings.set('safety.ladder', lowered);
    store.close();
    const again = reopen();
    expect(migrateConfirmTags(again)).toEqual({ changed: [] });
    expect(ladder(again).development.execute).toBe('allow');
    again.close();
  });

  it('changes nothing for the default confirmTags: production is already stricter', () => {
    const { store } = open();
    expect(migrateConfirmTags(store)).toEqual({ changed: [] });
    expect(ladder(store)).toEqual(DEFAULT_SAFETY_LADDER);
    store.close();
  });

  it('a personal production rung looser than confirm is raised back', () => {
    const { store } = open();
    const start = structuredClone(DEFAULT_SAFETY_LADDER) as SafetyLadder;
    start.production.execute = 'allow';
    store.settings.set('safety.ladder', start);
    expect(migrateConfirmTags(store)).toEqual({ changed: ['production'] });
    expect(ladder(store).production.execute).toBe('confirm');
    store.close();
  });
});

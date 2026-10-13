import type { CodeScratchpadDraft } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { ProjectRecordData } from '../../src/store/types';
import { STORES, useStore } from './fixtures';

// Run-code design §4: personal scratchpads, in both stores.

const data: ProjectRecordData = {
  name: 'shop',
  color: null,
  environments: [{ key: 'local', name: 'Local', tag: 'local' }],
  detected: {
    laravel: false,
    phpConstraint: null,
    nodeEngines: null,
    gitRemote: null,
    defaultBranch: null,
    envDatabase: null,
  },
  lastGoodFile: null,
};

const draft = (extra: Partial<CodeScratchpadDraft> = {}): CodeScratchpadDraft => ({
  name: 'users',
  code: 'User::count()',
  projectId: null,
  environmentKey: null,
  ...extra,
});

describe.each(STORES)('%s store: code scratchpads', (_name, make) => {
  const f = useStore(make);

  it('inserts with a generated id and timestamps, then gets', () => {
    const pad = f.store.codeScratchpads.insert(draft());
    expect(pad).toEqual({
      id: 'id-000001',
      ...draft(),
      createdAt: '2026-10-02T10:00:00.000Z',
      updatedAt: '2026-10-02T10:00:00.000Z',
    });
    expect(f.store.codeScratchpads.get(pad.id)).toEqual(pad);
    expect(f.store.codeScratchpads.get('nope')).toBeNull();
  });

  it("lists global ones, or a Project's and the global ones, newest first", () => {
    const shop = f.store.projects.insert({ rootPath: '/shop', data });
    const blog = f.store.projects.insert({ rootPath: '/blog', data });
    const global = f.store.codeScratchpads.insert(draft({ name: 'global' }));
    f.clock.now = '2026-10-02T11:00:00.000Z';
    const mine = f.store.codeScratchpads.insert(
      draft({ name: 'mine', projectId: shop.id, environmentKey: 'local' }),
    );
    f.clock.now = '2026-10-02T12:00:00.000Z';
    const other = f.store.codeScratchpads.insert(draft({ name: 'other', projectId: blog.id }));
    expect(f.store.codeScratchpads.list({}).map((p) => p.id)).toEqual([global.id]);
    expect(f.store.codeScratchpads.list({ projectId: shop.id }).map((p) => p.id)).toEqual([
      mine.id,
      global.id,
    ]);
    expect(f.store.codeScratchpads.list({ projectId: blog.id }).map((p) => p.id)).toEqual([
      other.id,
      global.id,
    ]);
    f.clock.now = '2026-10-02T13:00:00.000Z';
    f.store.codeScratchpads.update(global.id, { code: '1' });
    expect(f.store.codeScratchpads.list({ projectId: shop.id }).map((p) => p.id)).toEqual([
      global.id,
      mine.id,
    ]);
  });

  it('updates the given fields and bumps updatedAt; NOT_FOUND for an unknown id', () => {
    const shop = f.store.projects.insert({ rootPath: '/shop', data });
    const pad = f.store.codeScratchpads.insert(draft());
    f.clock.now = '2026-10-02T11:00:00.000Z';
    const updated = f.store.codeScratchpads.update(pad.id, {
      name: 'renamed',
      projectId: shop.id,
      environmentKey: 'local',
    });
    expect(updated).toEqual({
      ...pad,
      name: 'renamed',
      projectId: shop.id,
      environmentKey: 'local',
      updatedAt: '2026-10-02T11:00:00.000Z',
    });
    expect(f.store.codeScratchpads.get(pad.id)).toEqual(updated);
    expect(() => f.store.codeScratchpads.update('nope', { name: 'x' })).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
  });

  it('removes', () => {
    const pad = f.store.codeScratchpads.insert(draft());
    f.store.codeScratchpads.remove(pad.id);
    expect(f.store.codeScratchpads.get(pad.id)).toBeNull();
    f.store.codeScratchpads.remove(pad.id);
  });

  it('removing the Project makes its scratchpads global', () => {
    const shop = f.store.projects.insert({ rootPath: '/shop', data });
    const pad = f.store.codeScratchpads.insert(draft({ projectId: shop.id, environmentKey: 'local' }));
    f.store.projects.remove(shop.id);
    expect(f.store.codeScratchpads.get(pad.id)).toMatchObject({ projectId: null, environmentKey: null });
    expect(f.store.codeScratchpads.list({}).map((p) => p.id)).toEqual([pad.id]);
  });

  it('copies what goes in and out', () => {
    const pad = f.store.codeScratchpads.insert(draft());
    pad.name = 'changed';
    expect(f.store.codeScratchpads.get(pad.id)?.name).toBe('users');
  });
});

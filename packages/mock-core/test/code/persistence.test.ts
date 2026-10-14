import { describe, expect, it } from 'vitest';

import { CODE_SCRATCHPAD_IDS } from '#mock-core/applets/code/fixtures';
import { PROJECT_IDS } from '#mock-core/testing';
import { memoryStorage, setup } from '../helpers';

// Review Focus 1: a reload (a new mock over the same storage) keeps scratchpads and shared files, per scenario.

describe('code persistence', () => {
  it('keeps created, edited and removed scratchpads and written shared files across a reload', async () => {
    const storage = memoryStorage();
    const first = setup({ scenario: 'code', storage });
    const created = await first.core.code.scratchpads.create({
      draft: { name: 'kept', code: '1;', projectId: PROJECT_IDS.shop, environmentKey: 'staging' },
    });
    await first.core.code.scratchpads.update({ id: CODE_SCRATCHPAD_IDS.users, patch: { code: 'edited;' } });
    await first.core.code.scratchpads.remove({ id: CODE_SCRATCHPAD_IDS.scratch });
    await first.core.code.scratchpads.writeShared({
      projectId: PROJECT_IDS.shop,
      fileName: 'notes.php',
      code: 'return 1;',
    });
    first.close();

    const second = setup({ scenario: 'code', storage });
    const list = await second.core.code.scratchpads.list({ projectId: PROJECT_IDS.shop });
    expect(list.personal.map((s) => s.name).sort()).toEqual(['kept', 'orders', 'users']);
    expect(list.personal.find((s) => s.id === CODE_SCRATCHPAD_IDS.users)?.code).toBe('edited;');
    expect(list.shared.map((s) => s.fileName)).toEqual(['notes.php', 'top-customers.php']);
    const resolved = await second.core.projects.resolve({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'staging',
    });
    expect(resolved.links).toContainEqual(
      expect.objectContaining({ applet: 'code', kind: 'scratchpad', targetId: created.id, name: 'kept' }),
    );
    second.close();

    const other = setup({ scenario: 'projects', storage });
    expect(other.mock.state.codeScratchpads.size).toBe(0);
    other.close();
  });

  it('falls back to the seed when the slice is unreadable', () => {
    const storage = memoryStorage();
    storage.setItem('suite.mock.v1.code.codeScratchpads', JSON.stringify({ scratchpads: [{ id: 1 }] }));
    const { mock, close } = setup({ scenario: 'code', storage });
    expect(mock.state.codeScratchpads.size).toBe(3);
    expect(mock.state.projectLinks.filter((l) => l.applet === 'code')).toHaveLength(2);
    close();
  });
});

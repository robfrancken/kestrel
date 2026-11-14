import { describe, expect, it } from 'vitest';

import { setup } from './helpers';

// snippets.* in the mock (WP 5.13 PR 1): files live in the mock's file map; a path the map doesn't hold reads the
// fixture, so the browser UI can import from whatever path its fake dialog returns.

const entry = { name: 'Select all', prefix: 'selall', description: '', body: 'SELECT * FROM ${1:table}' };

describe('snippets in the mock', () => {
  it('reads back what it wrote, without ids or connections', async () => {
    const { mock, core, close } = setup({ scenario: 'empty' });
    const withId = { ...entry, id: 's1', connectionId: 'c1' };
    expect(await core.snippets.writeFile({ path: '/tmp/s.json', snippets: [withId] })).toBeNull();
    expect(JSON.parse(mock.state.files.get('/tmp/s.json') ?? 'null')).toEqual({
      version: 1,
      snippets: [entry],
    });
    expect(await core.snippets.readFile({ path: '/tmp/s.json' })).toEqual({ snippets: [entry], skipped: 0 });
    close();
  });

  it('reads the fixture from a path it never wrote: six snippets, one skipped', async () => {
    const { core, close } = setup();
    const read = await core.snippets.readFile({ path: '/Users/dev/team-snippets.json' });
    expect(read.snippets).toHaveLength(6);
    expect(read.skipped).toBe(1);
    expect(new Set(read.snippets.map((s) => s.prefix)).size).toBe(read.snippets.length);
    close();
  });

  it('refuses a file that is not a snippet file', async () => {
    const { mock, core, close } = setup({ scenario: 'empty' });
    mock.state.files.set('/tmp/bad.json', '{"version": 2, "snippets": []}');
    await expect(core.snippets.readFile({ path: '/tmp/bad.json' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'invalidFile' },
    });
    close();
  });
});

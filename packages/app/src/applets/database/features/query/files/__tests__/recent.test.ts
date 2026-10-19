import { describe, expect, it } from 'vitest';

import { addRecent, parseRecent, RECENT_LIMIT, removeRecent } from '../recent';

// Database 1.x §6.1: the last 20 files opened or saved, newest first.

const at = (n: number) => `2026-10-18T10:00:${String(n).padStart(2, '0')}.000Z`;

describe('recent files', () => {
  it('puts the newest first and keeps each path once', () => {
    let list = addRecent([], '/q/a.sql', at(1), 'linux');
    list = addRecent(list, '/q/b.sql', at(2), 'linux');
    list = addRecent(list, '/q/a.sql', at(3), 'linux');
    expect(list).toEqual([
      { path: '/q/a.sql', openedAt: at(3) },
      { path: '/q/b.sql', openedAt: at(2) },
    ]);
  });

  it('dedupes case-insensitively on macOS and Windows, not on Linux', () => {
    const list = addRecent([], '/Q/Orders.sql', at(1), 'darwin');
    expect(addRecent(list, '/q/orders.sql', at(2), 'darwin')).toEqual([
      { path: '/q/orders.sql', openedAt: at(2) },
    ]);
    expect(addRecent(list, 'C:\\Q\\ORDERS.SQL', at(2), 'win32')).toHaveLength(2);
    expect(addRecent(list, '/q/orders.sql', at(2), 'linux')).toHaveLength(2);
    expect(removeRecent(addRecent([], 'C:\\Q\\a.sql', at(1), 'win32'), 'c:\\q\\A.SQL', 'win32')).toEqual([]);
  });

  it(`keeps at most ${RECENT_LIMIT}`, () => {
    let list = parseRecent([]);
    for (let n = 0; n < 25; n++) list = addRecent(list, `/q/${n}.sql`, at(n), 'linux');
    expect(list).toHaveLength(RECENT_LIMIT);
    expect(list[0]?.path).toBe('/q/24.sql');
    expect(list.at(-1)?.path).toBe('/q/5.sql');
  });

  it('removes a file that is gone', () => {
    const list = addRecent(addRecent([], '/q/a.sql', at(1), 'linux'), '/q/b.sql', at(2), 'linux');
    expect(removeRecent(list, '/q/a.sql', 'linux').map((entry) => entry.path)).toEqual(['/q/b.sql']);
  });

  it('keeps only valid entries of what uiState holds', () => {
    expect(parseRecent(null)).toEqual([]);
    expect(parseRecent('x')).toEqual([]);
    expect(
      parseRecent([
        { path: '/q/a.sql', openedAt: at(1), extra: 1 },
        { path: 3 },
        null,
        { path: '', openedAt: at(2) },
      ]),
    ).toEqual([{ path: '/q/a.sql', openedAt: at(1) }]);
  });
});

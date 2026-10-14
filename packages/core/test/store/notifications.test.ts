import type { SuiteNotification } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { STORES, useStore } from './fixtures';

// Suite principles §7: the in-app notification list, in both stores.

const notification = (id: string, extra: Partial<SuiteNotification> = {}): SuiteNotification => ({
  id,
  applet: 'database',
  level: 'success',
  title: `Job ${id} finished`,
  body: '',
  at: '2026-10-02T10:00:00.000Z',
  read: false,
  link: null,
  projectId: null,
  environmentKey: null,
  ...extra,
});

describe.each(STORES)('%s store: notifications', (_name, make) => {
  const f = useStore(make);

  it('lists newest first and keeps only the newest `keep`', () => {
    for (const id of ['a', 'b', 'c']) f.store.notifications.add(notification(id), 2);
    expect(f.store.notifications.list().map((n) => n.id)).toEqual(['c', 'b']);
    expect(f.store.notifications.list()[0]).toEqual(notification('c'));
  });

  it('marks the given ones read, or all of them', () => {
    for (const id of ['a', 'b', 'c']) f.store.notifications.add(notification(id), 50);
    f.store.notifications.markRead(['b', 'unknown']);
    expect(f.store.notifications.list().map((n) => [n.id, n.read])).toEqual([
      ['c', false],
      ['b', true],
      ['a', false],
    ]);
    f.store.notifications.markRead();
    expect(f.store.notifications.list().every((n) => n.read)).toBe(true);
  });

  it('keeps a link and a Project context', () => {
    const linked = notification('a', {
      link: 'x://shell/openTimeline',
      projectId: 'p1',
      environmentKey: 'prod',
    });
    f.store.notifications.add(linked, 50);
    expect(f.store.notifications.list()).toEqual([linked]);
  });
});

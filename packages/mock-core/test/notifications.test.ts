import { NOTIFICATIONS_KEPT } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { postNotification } from '../src/runtime/notifications';
import { memoryStorage, record, setup } from './helpers';

// notifications.* in the mock core (suite principles §7): the twin of the core's notifications service.

const input = (title: string) => ({
  applet: 'database',
  level: 'success' as const,
  title,
  body: '',
  link: null,
  projectId: null,
  environmentKey: null,
});

describe('notifications.*', () => {
  it('the projects scenario seeds two, one with a link', async () => {
    const { core, close } = setup({ scenario: 'projects' });
    const list = await core.notifications.list();
    expect(list).toHaveLength(2);
    expect(list.filter((n) => n.link !== null)).toHaveLength(1);
    close();
  });

  it('starts empty elsewhere, posts and broadcasts, and keeps the newest 50', async () => {
    const { mock, core, close } = setup();
    expect(await core.notifications.list()).toEqual([]);
    const seen = record(core, ['notification.posted']);
    for (let i = 0; i < NOTIFICATIONS_KEPT + 2; i++) postNotification(mock.state, input(`n${i}`));
    await Promise.resolve();
    expect(seen).toHaveLength(NOTIFICATIONS_KEPT + 2);
    const list = await core.notifications.list();
    expect(list).toHaveLength(NOTIFICATIONS_KEPT);
    expect(list[0]).toMatchObject({ title: `n${NOTIFICATIONS_KEPT + 1}`, read: false });
    close();
  });

  it('marks some or all read, and keeps them across a reload', async () => {
    const storage = memoryStorage();
    const first = setup({ storage });
    const a = postNotification(first.mock.state, input('a'));
    postNotification(first.mock.state, input('b'));
    await first.core.notifications.markRead({ ids: [a.id] });
    expect((await first.core.notifications.list()).map((n) => [n.title, n.read])).toEqual([
      ['b', false],
      ['a', true],
    ]);
    first.close();
    const second = setup({ storage });
    await second.core.notifications.markRead({});
    expect((await second.core.notifications.list()).map((n) => [n.title, n.read])).toEqual([
      ['b', true],
      ['a', true],
    ]);
    second.close();
  });
});

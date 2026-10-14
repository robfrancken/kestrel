import { NOTIFICATIONS_KEPT } from '@suite/contracts';
import { beforeEach, describe, expect, it } from 'vitest';

import { createNotificationsService, type NotificationsService } from '../../src/notifications/service';
import { createMemoryStore } from '../../src/store/memory';
import { recordingEvents } from '../runtime/fakes';

// Notifications (suite principles §7): the core keeps the newest NOTIFICATIONS_KEPT and broadcasts each one.

let events: ReturnType<typeof recordingEvents>;
let service: NotificationsService;

const input = (title = 'Back up shop finished') => ({
  applet: 'database',
  level: 'success' as const,
  title,
  body: '3 MB backed up',
  link: null,
  projectId: null,
  environmentKey: null,
});

beforeEach(() => {
  events = recordingEvents();
  service = createNotificationsService({
    store: createMemoryStore(),
    events,
    now: () => new Date('2026-10-02T10:00:00.000Z'),
  });
});

describe('notifications service', () => {
  it('posts an unread notification and broadcasts it', () => {
    const posted = service.post(input());
    expect(posted).toMatchObject({ ...input(), at: '2026-10-02T10:00:00.000Z', read: false });
    expect(posted.id).not.toBe('');
    expect(service.list()).toEqual([posted]);
    expect(events.of('notification.posted').map((e) => e.payload)).toEqual([{ notification: posted }]);
  });

  it(`keeps the newest ${NOTIFICATIONS_KEPT}`, () => {
    for (let i = 0; i < NOTIFICATIONS_KEPT + 5; i++) service.post(input(`job ${i}`));
    const kept = service.list();
    expect(kept).toHaveLength(NOTIFICATIONS_KEPT);
    expect(kept[0]?.title).toBe(`job ${NOTIFICATIONS_KEPT + 4}`);
    expect(kept.at(-1)?.title).toBe('job 5');
  });

  it('markRead without ids marks them all; with ids only those', () => {
    const a = service.post(input('a'));
    service.post(input('b'));
    service.markRead([a.id]);
    expect(service.list().map((n) => [n.title, n.read])).toEqual([
      ['b', false],
      ['a', true],
    ]);
    service.markRead();
    expect(service.list().every((n) => n.read)).toBe(true);
  });

  it('shortens an overlong title and body instead of failing', () => {
    const posted = service.post({ ...input('t'.repeat(300)), body: 'b'.repeat(2000) });
    expect(posted.title).toHaveLength(200);
    expect(posted.title.endsWith('…')).toBe(true);
    expect(posted.body).toHaveLength(1000);
  });

  it('rejects an invalid notification with INVALID_INPUT', () => {
    expect(() => service.post({ ...input(), title: '' })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(events.of('notification.posted')).toEqual([]);
  });
});

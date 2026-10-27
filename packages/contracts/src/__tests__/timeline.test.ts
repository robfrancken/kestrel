import { describe, expect, it } from 'vitest';

import {
  NOTIFICATIONS_KEPT,
  SuiteNotificationSchema,
  TIMELINE_DATA_MAX_BYTES,
  TIMELINE_KINDS,
  TIMELINE_PAGE_MAX,
  TimelineEventSchema,
  TimelineFilterSchema,
  TimelinePageSchema,
  TimelineRetentionSchema,
  type SuiteNotification,
  type TimelineEvent,
} from '../index';

// Suite principles and shell design §6 (the Project timeline) and §7 (notifications).

const event: TimelineEvent = {
  id: 't1',
  projectId: 'p1',
  environmentKey: 'production',
  applet: 'code',
  kind: 'approval',
  outcome: 'approved',
  summary: 'Run code on shop-prod',
  targetRef: 'run-1',
  actor: { kind: 'user' },
  rung: 'typed',
  rungSource: 'team',
  at: '2026-10-14T10:00:00.000Z',
  link: null,
  data: { rows: 3 },
};

const paths = (value: unknown) =>
  TimelineEventSchema.safeParse(value).error?.issues.map((issue) => issue.path) ?? [];

describe('timeline events (§6)', () => {
  it('parses an event, and one by an agent with no environment, rung or outcome', () => {
    expect(TimelineEventSchema.parse(event)).toEqual(event);
    const agent = {
      ...event,
      environmentKey: null,
      kind: 'deploy',
      outcome: null,
      actor: { kind: 'agent', name: 'Claude' },
      rung: null,
      rungSource: null,
      link: 'scheme://deploy/openFailedDeploy?p=e30',
      data: {},
    };
    expect(TimelineEventSchema.parse(agent)).toEqual(agent);
    expect(TIMELINE_KINDS).toContain('snapshotRestore');
    expect(TIMELINE_KINDS).toContain('serverChange'); // deploy Phase 2 plan §5.7
    expect(TIMELINE_KINDS).toContain('provision'); // deploy Phase 3 plan §5.4
    expect(TIMELINE_KINDS).toContain('smoke'); // deploy Phase 4 plan §3.1.2
  });

  it('rejects an agent without a name and an unknown kind, outcome or rung', () => {
    for (const patch of [
      { actor: { kind: 'agent' } },
      { actor: { kind: 'agent', name: '' } },
      { actor: { kind: 'robot' } },
      { kind: 'coffee' },
      { outcome: 'maybe' },
      { rung: 'sometimes' },
      { rungSource: 'boss' },
    ])
      expect(TimelineEventSchema.safeParse({ ...event, ...patch }).success, JSON.stringify(patch)).toBe(
        false,
      );
  });

  it('keeps the summary to one line of at most 500 characters', () => {
    expect(TimelineEventSchema.safeParse({ ...event, summary: 'x'.repeat(500) }).success).toBe(true);
    expect(TimelineEventSchema.safeParse({ ...event, summary: 'x'.repeat(501) }).success).toBe(false);
    expect(TimelineEventSchema.safeParse({ ...event, summary: 'one\ntwo' }).success).toBe(false);
    expect(TimelineEventSchema.safeParse({ ...event, summary: '' }).success).toBe(false);
  });

  it('caps data at 16 KB of JSON', () => {
    // {"x":"…"} is 8 bytes plus the string.
    const data = (bytes: number) => ({ x: 'a'.repeat(bytes - 8) });
    expect(JSON.stringify(data(TIMELINE_DATA_MAX_BYTES))).toHaveLength(16 * 1024);
    expect(TimelineEventSchema.safeParse({ ...event, data: data(TIMELINE_DATA_MAX_BYTES) }).success).toBe(
      true,
    );
    expect(paths({ ...event, data: data(TIMELINE_DATA_MAX_BYTES + 1) })).toEqual([['data']]);
    // Bytes, not characters: 'é' is two bytes in UTF-8.
    expect(
      TimelineEventSchema.safeParse({ ...event, data: { x: 'é'.repeat(TIMELINE_DATA_MAX_BYTES / 2) } })
        .success,
    ).toBe(false);
  });

  it('rejects secret-looking keys in data, naming their path', () => {
    expect(paths({ ...event, data: { auth: { Token: 'x' } } })).toEqual([['data', 'auth', 'Token']]);
    expect(paths({ ...event, data: { steps: [{ password: 'x' }] } })).toEqual([
      ['data', 'steps', 0, 'password'],
    ]);
    expect(
      paths({ ...event, data: { env: { DB_PASSWORD: 'x', client_secret: 'y' }, accessToken: 'z' } }),
    ).toEqual([
      ['data', 'env', 'DB_PASSWORD'],
      ['data', 'env', 'client_secret'],
      ['data', 'accessToken'],
    ]);
    expect(
      TimelineEventSchema.safeParse({ ...event, data: { tokenCount: 3, passwordChangedAt: 'x' } }).success,
    ).toBe(true);
  });
});

describe('timeline filters, pages and retention (§6)', () => {
  it('parses a filter and rejects an unknown kind, actor or key', () => {
    const filter = { environmentKey: 'production', applet: 'code', actor: 'agent', kind: 'codeRun' };
    expect(TimelineFilterSchema.parse(filter)).toEqual(filter);
    expect(TimelineFilterSchema.parse({})).toEqual({});
    expect(TimelineFilterSchema.safeParse({ kind: 'coffee' }).success).toBe(false);
    expect(TimelineFilterSchema.safeParse({ actor: 'robot' }).success).toBe(false);
    expect(TimelineFilterSchema.safeParse({ projectId: 'p1' }).success).toBe(false);
  });

  it('parses a page, newest first, with a cursor', () => {
    const page = { events: [event], nextCursor: 'c2' };
    expect(TimelinePageSchema.parse(page)).toEqual(page);
    expect(TimelinePageSchema.parse({ events: [], nextCursor: null })).toEqual({
      events: [],
      nextCursor: null,
    });
    expect(TIMELINE_PAGE_MAX).toBe(500);
  });

  it('bounds retention to 1–3650 days and 100–100,000 entries', () => {
    expect(TimelineRetentionSchema.parse({ days: 90, maxEntries: 5000 })).toEqual({
      days: 90,
      maxEntries: 5000,
    });
    for (const value of [
      { days: 1, maxEntries: 100 },
      { days: 3650, maxEntries: 100_000 },
    ])
      expect(TimelineRetentionSchema.safeParse(value).success, JSON.stringify(value)).toBe(true);
    for (const value of [
      { days: 0, maxEntries: 5000 },
      { days: 3651, maxEntries: 5000 },
      { days: 1.5, maxEntries: 5000 },
      { days: 90, maxEntries: 99 },
      { days: 90, maxEntries: 100_001 },
      { days: 90 },
    ])
      expect(TimelineRetentionSchema.safeParse(value).success, JSON.stringify(value)).toBe(false);
  });
});

describe('notifications (§7)', () => {
  const notification: SuiteNotification = {
    id: 'n1',
    applet: 'deploy',
    level: 'error',
    title: 'Deploy to shop · Production failed',
    body: "Failed at step 'migrate'",
    at: '2026-10-14T10:00:00.000Z',
    read: false,
    link: 'scheme://deploy/openFailedDeploy?p=e30',
    projectId: 'p1',
    environmentKey: 'production',
  };

  it('parses a notification, and one without a link or Project', () => {
    expect(SuiteNotificationSchema.parse(notification)).toEqual(notification);
    const bare = { ...notification, link: null, projectId: null, environmentKey: null, body: '' };
    expect(SuiteNotificationSchema.parse(bare)).toEqual(bare);
    expect(NOTIFICATIONS_KEPT).toBe(50);
  });

  it('bounds the title and body and the level', () => {
    for (const patch of [
      { title: '' },
      { title: 'x'.repeat(201) },
      { body: 'x'.repeat(1001) },
      { level: 'warning' },
      { applet: 'Deploy' },
    ])
      expect(
        SuiteNotificationSchema.safeParse({ ...notification, ...patch }).success,
        JSON.stringify(patch),
      ).toBe(false);
  });
});

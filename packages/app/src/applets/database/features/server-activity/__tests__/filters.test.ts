import type { ServerProcess } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { filterSessions, longRunning, NO_FILTERS } from '../composables/filters';

// The Sessions view's filters and long-running highlights (WP 5.10 plan §2.9).

const process = (id: string, overrides: Partial<ServerProcess> = {}): ServerProcess => ({
  id,
  user: 'shop_app',
  database: 'shop',
  clientAddress: '10.0.4.17',
  applicationName: 'checkout',
  state: 'active',
  query: "UPDATE orders SET status = 'paid'",
  queryTruncated: false,
  backendStartedAt: null,
  queryStartedAt: null,
  durationMs: 1000,
  wait: null,
  blockedBy: [],
  background: false,
  own: false,
  ...overrides,
});

const ids = (list: ServerProcess[]) => list.map((p) => p.id);

describe('filterSessions', () => {
  const all = [
    process('1'),
    process('2', { state: 'idle' }),
    process('3', { background: true, user: null }),
    process('4', { own: true }),
    process('5', {
      user: 'reporting',
      applicationName: 'metabase',
      clientAddress: '10.0.9.2',
      query: 'SELECT count(*) FROM customers',
    }),
  ];

  it('keeps everything without filters', () => {
    expect(ids(filterSessions(all, NO_FILTERS))).toEqual(['1', '2', '3', '4', '5']);
  });

  it('hides idle, background and own sessions on request', () => {
    expect(ids(filterSessions(all, { ...NO_FILTERS, hideIdle: true }))).toEqual(['1', '3', '4', '5']);
    expect(ids(filterSessions(all, { ...NO_FILTERS, hideBackground: true }))).toEqual(['1', '2', '4', '5']);
    expect(ids(filterSessions(all, { ...NO_FILTERS, hideOwn: true }))).toEqual(['1', '2', '3', '5']);
  });

  it('searches id, user, database, application, client and query, ignoring case', () => {
    const search = (text: string) => ids(filterSessions(all, { ...NO_FILTERS, search: text }));
    expect(search('METABASE')).toEqual(['5']);
    expect(search('customers')).toEqual(['5']);
    expect(search('10.0.4')).toEqual(['1', '2', '3', '4']);
    expect(search('5')).toEqual(['5']);
    expect(search('  ')).toEqual(['1', '2', '3', '4', '5']);
  });
});

describe('longRunning', () => {
  it('warns from 2 s and alarms from 5 s, while busy or in a transaction', () => {
    expect(longRunning(process('1', { durationMs: 1999 }))).toBe('none');
    expect(longRunning(process('1', { durationMs: 2000 }))).toBe('warning');
    expect(longRunning(process('1', { durationMs: 5000, state: 'waiting' }))).toBe('danger');
    expect(longRunning(process('1', { durationMs: 95_000, state: 'idleInTransaction' }))).toBe('danger');
    expect(longRunning(process('1', { durationMs: 95_000, state: 'idle' }))).toBe('none');
    expect(longRunning(process('1', { durationMs: null }))).toBe('none');
  });
});

import { describe, expect, it } from 'vitest';

import {
  CORE_EVENTS,
  CORE_METHODS,
  defaultSettings,
  parseSettingValue,
  HistoryEntrySchema,
  PARAMETER_STYLES,
  QUERY_PARAMS_MAX,
  QUERY_PARAM_KEY_PATTERN,
} from '../index';

// WP 4.1 for WP 5.13: query parameters on query.run, in history and on statementFinished.

const run = CORE_METHODS['query.run'].params;
const base = { connectionId: 'c1', sessionKey: 'tab:t1', sql: 'SELECT ?, :name, $3', sqlOffset: 0 } as const;

describe('query parameters (WP 4.1)', () => {
  it('takes values by position and by name, tagged values included', () => {
    const params = { '1': 42, name: 'Ada', '3': { $t: 'bigint', v: '9007199254740993' }, ö_x: null };
    expect(run.parse({ ...base, params })).toMatchObject({ params });
    expect(run.parse(base)).not.toHaveProperty('params');
  });

  it('refuses keys outside the key rules and more than QUERY_PARAMS_MAX of them', () => {
    for (const key of ['1a', '0', '01', '10000', ':name', 'a b', ''])
      expect(QUERY_PARAM_KEY_PATTERN.test(key), key).toBe(false);
    expect(run.safeParse({ ...base, params: { '1a': 1 } }).success).toBe(false);
    const many = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`p${i}`, i]));
    expect(run.safeParse({ ...base, params: many(QUERY_PARAMS_MAX) }).success).toBe(true);
    expect(run.safeParse({ ...base, params: many(QUERY_PARAMS_MAX + 1) }).success).toBe(false);
  });

  it('reports inlined parameters and keeps them in history, both optional', () => {
    const finished = CORE_EVENTS['query.statementFinished'].payload;
    const payload = {
      runId: 'r1',
      index: 0,
      status: 'ok',
      durationMs: 1,
      rowsAffected: null,
      notices: [],
      error: null,
      resultId: null,
      command: 'SELECT',
    };
    expect(finished.parse(payload)).toEqual(payload);
    expect(finished.parse({ ...payload, paramsInlined: true })).toMatchObject({ paramsInlined: true });
    const entry = {
      id: 'h1',
      connectionId: 'c1',
      connectionName: 'local',
      database: null,
      sql: 'SELECT ?',
      executedAt: '2026-10-20T00:00:00.000Z',
      durationMs: 1,
      status: 'ok',
      rowCount: 1,
      rowsAffected: null,
      errorMessage: null,
      origin: 'editor',
    };
    expect(HistoryEntrySchema.parse(entry)).toEqual(entry);
    expect(HistoryEntrySchema.parse({ ...entry, params: { '1': 7 } }).params).toEqual({ '1': 7 });
    expect(HistoryEntrySchema.parse({ ...entry, params: null }).params).toBeNull();
  });

  it('treats every placeholder style as a parameter by default', () => {
    expect(defaultSettings()['query.parameterStyles']).toEqual([...PARAMETER_STYLES]);
    expect(() => parseSettingValue('query.parameterStyles', ['questionMark', 'questionMark'])).toThrow();
    expect(parseSettingValue('query.parameterStyles', ['questionMark'])).toEqual(['questionMark']);
    expect(PARAMETER_STYLES).toEqual(['colonName', 'dollarNumber', 'questionMark', 'dollarBrace']);
  });
});

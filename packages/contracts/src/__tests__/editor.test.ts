import { describe, expect, it } from 'vitest';

import {
  ConnectionTabsSchema,
  CORE_METHODS,
  EDITOR_GROUPS_MAX,
  parseSettingValue,
  SavedQuerySchema,
  type ConnectionTabs,
  type EditorSplit,
} from '../index';

// WP 4.1 for WPs 5.14 (split editors), 5.15 (result charts) and 5.22 (the interface language).

const tab = (id: string) => ({
  id,
  type: 'query',
  title: id,
  connectionId: 'c1',
  pinned: false,
  payload: null,
});
const v1: ConnectionTabs = {
  connectionId: 'c1',
  tabs: [tab('a'), tab('b'), tab('c')],
  activeTabId: 'a',
  database: null,
  schema: null,
};
const group = (id: string, tabIds: string[]): EditorSplit => ({
  kind: 'group',
  id,
  tabIds,
  activeTabId: tabIds[0] ?? null,
});
const split = (children: EditorSplit[], direction: 'row' | 'column' = 'row'): EditorSplit => ({
  kind: 'split',
  direction,
  sizes: children.map(() => 1 / children.length),
  children,
});
const withGroups = (root: EditorSplit, activeGroupId = 'g1') => ({ ...v1, groups: { root, activeGroupId } });
const problems = (tabs: object) => {
  const parsed = ConnectionTabsSchema.safeParse(tabs);
  return parsed.success ? [] : parsed.error.issues.map((issue) => issue.message);
};

describe('editor groups (WP 4.1 for 5.14)', () => {
  it('a v1 workspace loads with no groups', () => {
    expect(ConnectionTabsSchema.parse(v1)).toEqual(v1);
  });

  it('groups round-trip', () => {
    const tabs = withGroups(
      split([group('g1', ['a']), split([group('g2', ['b']), group('g3', ['c'])], 'column')]),
    );
    expect(ConnectionTabsSchema.parse(tabs)).toEqual(tabs);
  });

  it('refuses a tab in two groups, a missing tab and an unknown one', () => {
    expect(problems(withGroups(split([group('g1', ['a', 'b']), group('g2', ['b', 'c'])])))).toContain(
      'A tab is in two editor groups',
    );
    expect(problems(withGroups(split([group('g1', ['a']), group('g2', ['b'])])))).toContain(
      'Every tab must be in exactly one editor group',
    );
    expect(problems(withGroups(split([group('g1', ['a', 'b']), group('g2', ['c', 'zz'])])))).toContain(
      'Every tab must be in exactly one editor group',
    );
  });

  it('bounds the split: groups, depth, sizes and the active group', () => {
    const five = split(['a', 'b', 'c', 'd', 'e'].map((id, i) => group(`g${i + 1}`, id < 'd' ? [id] : [])));
    expect(problems(withGroups(five))).toContain(`At most ${EDITOR_GROUPS_MAX} editor groups`);
    const deep = split([
      group('g1', ['a', 'b', 'c']),
      split([group('g2', []), split([group('g3', []), split([group('g4', []), group('g5', [])])])]),
    ]);
    expect(problems(withGroups(deep))).toContain('Editor splits nest at most 3 deep');
    const lopsided = { ...split([group('g1', ['a']), group('g2', ['b', 'c'])]), sizes: [1] } as EditorSplit;
    expect(problems(withGroups(lopsided))).toContain('A split needs one size per child');
    expect(problems(withGroups(group('g1', ['a', 'b', 'c']), 'g9'))).toContain(
      'The active group is not in the split',
    );
  });
});

describe('saved query metadata (WP 4.1 for 5.15)', () => {
  const query = {
    id: 'q1',
    name: 'Revenue',
    sql: 'SELECT day, sum(total) FROM orders GROUP BY day',
    folderId: null,
    connectionId: null,
    order: 0,
    createdAt: 'x',
    updatedAt: 'x',
  };

  it('saved query meta round-trips, and a v1 saved query has none', () => {
    const meta = { chart: { type: 'line', x: 'day', series: [{ column: 'sum', aggregate: 'none' }] } };
    expect(SavedQuerySchema.parse({ ...query, meta })).toEqual({ ...query, meta });
    expect(SavedQuerySchema.parse(query)).toEqual(query);
    expect(
      SavedQuerySchema.safeParse({ ...query, meta: { chart: { ...meta.chart, type: 'radar' } } }).success,
    ).toBe(false);
    const save = CORE_METHODS['savedQueries.save'].params;
    expect(save.parse({ query: { ...query, id: undefined, meta } }).query.meta).toEqual(meta);
  });
});

describe('general.language (WP 4.1 for 5.22)', () => {
  it('takes system or a BCP 47 tag', () => {
    for (const value of ['system', 'en', 'pt-BR', 'zh-Hant-TW'])
      expect(parseSettingValue('general.language', value)).toBe(value);
    for (const value of ['english', 'EN', 'pt_BR', '', 'e'])
      expect(() => parseSettingValue('general.language', value), value).toThrow();
  });
});

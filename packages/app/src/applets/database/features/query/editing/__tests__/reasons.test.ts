import type { ResultInfo } from '@suite/contracts';
import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { createI18n } from 'vue-i18n';

import catalog from '#app/applets/database/features/query/locales/en.json';
import NotEditableHint from '../NotEditableHint.vue';
import { editHint, type EditHint } from '../use-result-editing';

// Why a result can't be edited (WP 3.1 scope item 1): each reason the core reports, a streaming result, and a
// connection that became read-only after the result opened (Review Focus 4 and 5).

const info = (over: Partial<ResultInfo> = {}): ResultInfo => ({
  resultId: 'r1',
  runId: 'run',
  statementIndex: 0,
  columns: [],
  rowCount: 1,
  complete: true,
  truncated: false,
  editable: {
    table: { connectionId: 'c', database: 'main', schema: null, name: 't', kind: 'table' },
    keyColumns: ['id'],
  },
  notEditableReason: null,
  ...over,
});

describe('editHint', () => {
  it('is null for an editable, complete result', () => {
    expect(editHint(info(), true, 'off', false)).toBeNull();
  });

  it.each([
    'multipleTables',
    'noKeyColumns',
    'computedColumns',
    'unknownSource',
    'readOnly',
    'asyncMutations',
  ] as const)('passes the core’s reason %s through', (reason) => {
    expect(editHint(info({ editable: null, notEditableReason: reason }), true, 'off', false)).toBe(reason);
  });

  it('waits for a streaming result to complete', () => {
    expect(editHint(info({ complete: false }), false, 'off', false)).toBe('streaming');
  });

  it('is readOnly once the connection’s level became readOnly', () => {
    expect(editHint(info(), true, 'readOnly', false)).toBe('readOnly');
  });

  it('reports a result without editable info or reason as unknownSource', () => {
    expect(editHint(info({ editable: null }), true, 'off', false)).toBe('unknownSource');
  });

  // Hunt 8 D1: result edits save on the connection's own session, outside the tab's transaction, so they are off
  // until it ends. A reason that never goes away still comes first.
  it('is transaction while the tab’s transaction is open', () => {
    expect(editHint(info(), true, 'off', true)).toBe('transaction');
    expect(editHint(info({ complete: false }), false, 'off', true)).toBe('transaction');
    expect(editHint(info({ editable: null, notEditableReason: 'multipleTables' }), true, 'off', true)).toBe(
      'multipleTables',
    );
    expect(editHint(info(), true, 'readOnly', true)).toBe('readOnly');
  });
});

describe('NotEditableHint', () => {
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: catalog } });
  const sentence = (reason: EditHint): string =>
    mount(NotEditableHint, { props: { reason, resultId: 'r1' }, global: { plugins: [i18n] } }).text();

  it.each<[EditHint, string]>([
    ['multipleTables', 'columns from more than one table'],
    ['noKeyColumns', 'no key columns in the result'],
    ['computedColumns', 'computed columns'],
    ['unknownSource', 'source unknown'],
    ['readOnly', 'read-only connection'],
    ['streaming', 'editable when complete'],
    ['transaction', 'transaction open'],
  ])('says why for %s', (reason, text) => {
    expect(sentence(reason).toLowerCase()).toContain(text);
  });

  // WP 5.5 PR 6 (plan §2.12): an engine that runs updates and deletes later (ClickHouse) names itself, and the tooltip
  // says what to do instead.
  it('says the engine edits rows later for asyncMutations, with the way out as its tooltip', () => {
    const hint = mount(NotEditableHint, {
      props: { reason: 'asyncMutations', resultId: 'r1', engine: 'ClickHouse' },
      global: { plugins: [i18n] },
    }).get('[data-testid="query.result.r1.notEditable"]');
    expect(hint.text()).toBe('Not editable: ClickHouse changes rows later');
    expect(hint.attributes('title')).toBe(
      'Editing is off for ClickHouse: it runs updates and deletes later, as background mutations, so the grid can’t show what an edit did. Change rows with ALTER TABLE … UPDATE or DELETE in a query.',
    );
  });

  it('says to end the transaction first for transaction, in its tooltip', () => {
    const hint = mount(NotEditableHint, {
      props: { reason: 'transaction', resultId: 'r1' },
      global: { plugins: [i18n] },
    }).get('[data-testid="query.result.r1.notEditable"]');
    expect(hint.attributes('title')).toMatch(/commit or roll back/i);
  });
});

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
    expect(editHint(info(), true, 'off')).toBeNull();
  });

  it.each(['multipleTables', 'noKeyColumns', 'computedColumns', 'unknownSource', 'readOnly'] as const)(
    'passes the core’s reason %s through',
    (reason) => {
      expect(editHint(info({ editable: null, notEditableReason: reason }), true, 'off')).toBe(reason);
    },
  );

  it('waits for a streaming result to complete', () => {
    expect(editHint(info({ complete: false }), false, 'off')).toBe('streaming');
  });

  it('is readOnly once the connection’s level became readOnly', () => {
    expect(editHint(info(), true, 'readOnly')).toBe('readOnly');
  });

  it('reports a result without editable info or reason as unknownSource', () => {
    expect(editHint(info({ editable: null }), true, 'off')).toBe('unknownSource');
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
  ])('says why for %s', (reason, text) => {
    expect(sentence(reason).toLowerCase()).toContain(text);
  });
});

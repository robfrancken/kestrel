import { findParameters } from '@suite/sql-tools';
import { describe, expect, it } from 'vitest';

import { paramFields } from '../fields';
import type { ParamDraft } from '../values';

// The values dialog's rows (WP 5.13, plan §2.3): one per distinct key, in order of first appearance.

const found = (sql: string) => findParameters(sql, 'postgres');
const none = (): ParamDraft | undefined => undefined;

describe('paramFields', () => {
  it('gives one row per key, in order of first appearance, empty and auto by default', () => {
    const fields = paramFields(found('SELECT :b, :a, :b'), none);
    expect(fields.map((f) => f.key)).toEqual(['b', 'a']);
    expect(fields[0]?.draft).toEqual({ text: '', type: 'auto', isNull: false });
  });

  it('labels each row by every spelling of its key; a bare ? by its position', () => {
    const fields = paramFields(found('SELECT $1, ?, ?, ${x}'), none);
    expect(fields.map((f) => [f.key, f.labels])).toEqual([
      ['1', ['$1', '?1']],
      ['2', ['?2']],
      ['x', ['${x}']],
    ]);
  });

  it('prefills from what was remembered', () => {
    const remembered: ParamDraft = { text: '42', type: 'number', isNull: false };
    const fields = paramFields(found('SELECT :id'), (key) => (key === 'id' ? remembered : undefined));
    expect(fields[0]?.draft).toEqual(remembered);
  });
});

import { describe, expect, it } from 'vitest';

import { twoFiles } from './sqlite-files';

// DIFF-4 on SQLite, in process (WP 5.12 Task 5.3): 500 tables with an index and a foreign key each, and 50 views, on
// both sides, 20 differences between them; the compare takes under 10 s. The Docker servers' run is
// test/integration/diff-perf.integration.test.ts.

const TABLES = 500;
const VIEWS = 50;

function schema(changed: (i: number) => 'same' | 'missing' | 'extra'): string[] {
  const statements: string[] = [];
  for (let i = 0; i < TABLES; i++) {
    const how = changed(i);
    if (how === 'missing') continue;
    const parent = i === 0 ? '' : `, parent_id INTEGER REFERENCES t_${i - 1} (id)`;
    const extra = how === 'extra' ? ', legacy TEXT' : '';
    statements.push(`CREATE TABLE t_${i} (id INTEGER PRIMARY KEY, name TEXT NOT NULL${parent}${extra})`);
    statements.push(`CREATE INDEX t_${i}_name_idx ON t_${i} (name)`);
  }
  for (let i = 0; i < VIEWS; i++) statements.push(`CREATE VIEW v_${i} AS SELECT id, name FROM t_${i * 2}`);
  return statements;
}

describe('a large schema diff on SQLite', () => {
  it(`compares ${TABLES} tables and ${VIEWS} views in under 10 s`, { timeout: 120_000 }, async () => {
    // The target lacks the last 10 tables and has a column too many in 10 others.
    const source = schema(() => 'same');
    const target = schema((i) => (i >= TABLES - 10 ? 'missing' : i < 400 && i % 40 === 1 ? 'extra' : 'same'));
    const { compare } = await twoFiles(source, target);
    const started = performance.now();
    const diff = await compare();
    const elapsed = performance.now() - started;
    console.info(`schema diff of ${TABLES} SQLite tables: ${Math.round(elapsed)} ms`);
    expect(diff.items.filter((i) => i.kind === 'table' && i.change === 'added')).toHaveLength(10);
    expect(diff.items.filter((i) => i.kind === 'column' && i.change === 'removed')).toHaveLength(10);
    expect(elapsed).toBeLessThan(10_000);
  });
});

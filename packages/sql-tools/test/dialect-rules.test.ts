import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { RULES, rulesFor } from '../src/dialects';
import type { SqlDialect } from '../src/types';

const SRC = join(import.meta.dirname, '../src');
const DIALECTS: SqlDialect[] = ['generic', 'mariadb', 'mysql', 'postgres', 'sqlite'];

/** The package's own source files outside `src/dialects/` and the tests; `types.ts` declares the dialect union. */
const sources = readdirSync(SRC)
  .filter((name) => name.endsWith('.ts') && name !== 'types.ts')
  .map((name) => ({ name, text: readFileSync(join(SRC, name), 'utf8') }));

describe('dialect rules (WP 4.1)', () => {
  it('has one rules file per SqlDialect value', () => {
    expect(Object.keys(RULES).sort()).toEqual(DIALECTS);
    expect(readdirSync(join(SRC, 'dialects')).sort()).toEqual(
      [...DIALECTS.map((dialect) => `${dialect}.ts`), 'index.ts'].sort(),
    );
    for (const dialect of DIALECTS) expect(rulesFor(dialect).dialect).toBe(dialect);
  });

  it('keeps dialect checks inside src/dialects', () => {
    expect(sources.length).toBeGreaterThan(5);
    for (const { name, text } of sources) {
      expect(text, name).not.toMatch(/dialect\s*[!=]==/);
      expect(text, name).not.toMatch(/Record<SqlDialect/);
      // Naming a dialect is a branch on it: `isMySql(dialect)`, `new Set(['mysql', …]).has(dialect)`.
      expect(text, name).not.toMatch(/'(postgres|mysql|mariadb|sqlite|generic)'/);
    }
  });
});

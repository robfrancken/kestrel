import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type { Catalog } from '#driver-postgres/introspect/catalog';
import { REDSHIFT_CATALOG_SQL, type RedshiftQuery } from '#driver-postgres/profiles/redshift/introspect/sql';

// A Catalog that answers Redshift's catalog queries from test/fixtures/redshift/catalog/ (WP 5.6 plan §2.7): each
// `<QUERY>.json` holds the rows Redshift returns, as text, for each set of parameters; SHOW.json holds what each SHOW
// statement returns. A query without a fixture fails the test, so every query the introspector sends is one it was
// tested with.

export const FIXTURES = path.join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  '..',
  'test',
  'fixtures',
  'redshift',
);

interface QueryFixture {
  source: string;
  answers: { params: unknown[]; rows: Record<string, unknown>[] }[];
}

interface ShowFixture {
  source: string;
  statements: { sql: string; rows: Record<string, unknown>[] }[];
}

const read = <T>(file: string): T =>
  JSON.parse(readFileSync(path.join(FIXTURES, 'catalog', file), 'utf8')) as T;

/** Every fixture file's name, without `.json`. */
export const fixtureNames = (): string[] =>
  readdirSync(path.join(FIXTURES, 'catalog'))
    .filter((name) => name.endsWith('.json'))
    .map((name) => name.slice(0, -'.json'.length));

export function fakeCatalog(): { catalog: Catalog; asked: { sql: string; params: unknown[] }[] } {
  const asked: { sql: string; params: unknown[] }[] = [];
  const byText = new Map(
    Object.entries(REDSHIFT_CATALOG_SQL).map(([key, sql]) => [sql, key as RedshiftQuery] as const),
  );
  const catalog: Catalog = {
    database: 'dev',
    standardStrings: false,
    rows: <T>(sql: string, params: unknown[] = []) => {
      asked.push({ sql, params });
      if (sql.startsWith('SHOW ')) {
        const found = read<ShowFixture>('SHOW.json').statements.find((entry) => entry.sql === sql);
        if (!found) throw new Error(`No fixture for ${sql}`);
        return Promise.resolve(found.rows as T[]);
      }
      const key = byText.get(sql);
      if (!key) throw new Error(`Not one of REDSHIFT_CATALOG_SQL's queries: ${sql.slice(0, 80)}`);
      const answer = read<QueryFixture>(`${key}.json`).answers.find(
        (entry) => JSON.stringify(entry.params) === JSON.stringify(params),
      );
      if (!answer) throw new Error(`No fixture for ${key} with ${JSON.stringify(params)}`);
      return Promise.resolve(answer.rows as T[]);
    },
  };
  return { catalog, asked };
}

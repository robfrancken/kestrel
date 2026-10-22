import { createFakeDialect } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { familyOf, rulesFor, sameFamily } from '#core/diff/engines';
import { enumScript } from '#core/diff/engines/postgres';
import { col, table, tableRef } from './models';

// Engine rules (WP 5.12 §2.3): what each engine's catalog reports differently for the same definition.

describe('families', () => {
  it('puts MySQL and MariaDB together, and everything unknown in generic', () => {
    expect(familyOf('mysql')).toBe('mysql');
    expect(familyOf('mariadb')).toBe('mysql');
    expect(familyOf('postgres')).toBe('postgres');
    expect(familyOf('sqlite')).toBe('sqlite');
    expect(familyOf('fake')).toBe('generic');
  });

  it('compares MySQL with MariaDB, and never across families or unknown engines', () => {
    expect(sameFamily('mysql', 'mariadb')).toBe(true);
    expect(sameFamily('postgres', 'mysql')).toBe(false);
    expect(sameFamily('fake', 'fake')).toBe(true);
    expect(sameFamily('fake', 'other')).toBe(false);
  });

  it('qualifies Postgres by schema, MySQL by database and SQLite not at all', () => {
    const scope = { database: 'shop', schema: 'app' };
    expect(rulesFor('postgres').qualifier(scope)).toBe('app');
    expect(rulesFor('mysql').qualifier({ database: 'shop', schema: null })).toBe('shop');
    expect(rulesFor('sqlite').qualifier({ database: 'main', schema: null })).toBeNull();
  });
});

describe('types', () => {
  const t = table('t', []);
  const cases: [string, string, string, string, boolean][] = [
    ['MySQL integer display widths', 'mysql', 'bigint(20) unsigned', 'bigint unsigned', true],
    ['MySQL tinyint(1) keeps its width', 'mysql', 'tinyint(1)', 'tinyint', false],
    ['MariaDB int(11) and MySQL int', 'mariadb', 'int(11)', 'int', true],
    ['Postgres types as written', 'postgres', 'character varying(255)', 'character varying(255)', true],
    ['Postgres lengths matter', 'postgres', 'character varying(255)', 'character varying(10)', false],
    ['SQLite type case', 'sqlite', 'INTEGER', 'integer', true],
  ];
  for (const [name, engine, a, b, same] of cases)
    it(name, () => {
      const rules = rulesFor(engine);
      expect(rules.typeOf(col('c', a), t) === rules.typeOf(col('c', b), t)).toBe(same);
    });

  it("reads MariaDB's JSON (longtext with a json_valid check) as MySQL's json", () => {
    const check = { name: 'doc', expression: 'json_valid(`doc`)' };
    const maria = table('t', [col('doc', 'longtext')], { checks: [check] });
    const mysql = table('t', [col('doc', 'json')]);
    const rules = rulesFor('mariadb');
    expect(rules.typeOf(maria.columns[0]!, maria)).toBe(rules.typeOf(mysql.columns[0]!, mysql));
    expect(rules.impliedCheck(check, maria)).toBe(true);
    expect(rules.impliedCheck({ name: 'c', expression: 'qty > 0' }, maria)).toBe(false);
  });
});

describe('owners', () => {
  it('reads the Postgres owner and tablespace from the Info facts', () => {
    const t = table('t', [], { info: { owner: 'app', tablespace: 'fast' } });
    expect(rulesFor('postgres').ownerOf(t)).toBe('app');
    expect(rulesFor('postgres').tablespaceOf(t)).toBe('fast');
    expect(rulesFor('mysql').ownerOf(t)).toBeNull();
  });

  it('strips a MySQL DEFINER clause and keeps SQL SECURITY DEFINER', () => {
    const ddl =
      'CREATE ALGORITHM=UNDEFINED DEFINER=`root`@`%` SQL SECURITY DEFINER VIEW `v` AS select 1 AS `x`';
    expect(rulesFor('mysql').stripOwner(ddl)).toBe(
      'CREATE ALGORITHM=UNDEFINED SQL SECURITY DEFINER VIEW `v` AS select 1 AS `x`',
    );
    expect(rulesFor('postgres').stripOwner(ddl)).toBe(ddl);
  });
});

describe('Postgres enum changes', () => {
  const dialect = createFakeDialect();
  const type = { ...tableRef('order_status', 'public', 'type') };
  const use = { table: tableRef('orders'), column: 'status', default: "'new'::order_status" };

  it('appends values with ADD VALUE, in place, with quoted names and literal labels', () => {
    const out = enumScript(
      { ref: type, from: ['new', 'paid'], to: ['new', "it's", 'paid', 'void'] },
      dialect,
      [use],
    );
    expect(out.statements).toEqual([
      `ALTER TYPE "public"."order_status" ADD VALUE 'it''s' AFTER 'new'`,
      `ALTER TYPE "public"."order_status" ADD VALUE 'void' AFTER 'paid'`,
    ]);
    expect(out.dataLoss).toBe(false);
  });

  it('swaps the type when a value goes, dropping and restoring each column default around it', () => {
    const out = enumScript({ ref: type, from: ['new', 'paid', 'void'], to: ['new', 'paid'] }, dialect, [use]);
    expect(out.statements).toEqual([
      `ALTER TYPE "public"."order_status" RENAME TO "order_status_old"`,
      `CREATE TYPE "public"."order_status" AS ENUM ('new', 'paid')`,
      `ALTER TABLE "public"."orders" ALTER COLUMN "status" DROP DEFAULT`,
      `ALTER TABLE "public"."orders" ALTER COLUMN "status" TYPE "public"."order_status" USING "status"::text::"public"."order_status"`,
      `ALTER TABLE "public"."orders" ALTER COLUMN "status" SET DEFAULT 'new'::order_status`,
      `DROP TYPE "public"."order_status_old"`,
    ]);
    expect(out.dataLoss).toBe(true);
    expect(out.warnings.join(' ')).toContain('void');
  });

  it('swaps a reordered type too, without losing data', () => {
    const out = enumScript({ ref: type, from: ['a', 'b'], to: ['b', 'a'] }, dialect, []);
    expect(out.statements[0]).toContain('RENAME TO');
    expect(out.dataLoss).toBe(false);
  });
});

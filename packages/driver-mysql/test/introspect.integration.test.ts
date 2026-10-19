import { randomBytes } from 'node:crypto';

import { TableStructureSchema, type ObjectKind, type ObjectRef } from '@suite/contracts';
import type { ExecuteOptions } from '@suite/driver-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMysql, type MysqlSession } from '../src/connect';
import { asRoot, params, SERVERS, type TestServer } from './servers';

// WP 1.2 item 9 against the Docker servers: databases, objects, table(), ddl() and completion(). The defaults
// table is created identically everywhere, and every server must report the same normalized default text.

const WEIRD = "we`ird 'na\\me";

const DEFAULTS: Record<string, string | null> = {
  n_null: null,
  n_nn: null,
  n_def: '5',
  n_neg: '-1.50',
  s_null: null,
  s_lit: "'abc'",
  s_q: "'it''s'",
  s_bs: "'a\\\\b'",
  s_num: "'5'",
  s_empty: "''",
  s_word: "'NULL'",
  e: "'a'",
  st: "'x,y'",
  b1: "b'1'",
  bin: "X'6162'",
  d: "'2020-01-02'",
  ts: 'CURRENT_TIMESTAMP(6)',
  dt: 'CURRENT_TIMESTAMP',
  ex: "concat('a','b')",
  j: "'{}'",
  tx: null,
  g: null,
  f: '1.5',
  y: '2024',
};

const options = (): ExecuteOptions => ({
  signal: new AbortController().signal,
  batchSize: 100,
  onColumns: () => undefined,
  onRows: () => Promise.resolve(),
});

describe.each(SERVERS)('introspection: $label', (server: TestServer) => {
  const database = `suite_intro_${randomBytes(3).toString('hex')}`;
  const other = `${database}_other`;
  const q = (name: string) => `\`${database}\`.\`${name.replace(/`/g, '``')}\``;
  const ref = (name: string, kind: ObjectKind = 'table', db: string | null = database): ObjectRef => ({
    connectionId: '',
    database: db,
    schema: null,
    name,
    kind,
  });
  let session: MysqlSession;
  const mariadb = server.flavor === 'mariadb';

  beforeAll(async () => {
    await asRoot(server, [
      `CREATE DATABASE \`${database}\``,
      `CREATE DATABASE \`${other}\``,
      `CREATE TABLE ${q('customers')} (
         id INT AUTO_INCREMENT PRIMARY KEY,
         email VARCHAR(200) NOT NULL UNIQUE COMMENT 'login',
         name VARCHAR(100) COLLATE utf8mb4_bin,
         mood ENUM('ok','b''ad','a\\\\b') DEFAULT 'ok',
         KEY name_prefix (name(10))
       ) ENGINE=InnoDB COMMENT 'People who buy'`,
      `CREATE TABLE ${q('orders')} (
         id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
         customer_id INT NOT NULL,
         total DECIMAL(10,2) NOT NULL,
         placed DATETIME(3) NOT NULL,
         PRIMARY KEY (id),
         KEY by_customer (customer_id, placed DESC),
         CONSTRAINT orders_customer FOREIGN KEY (customer_id) REFERENCES ${q('customers')} (id)
           ON DELETE CASCADE ON UPDATE RESTRICT,
         CONSTRAINT total_positive CHECK (total >= 0)
       )`,
      `CREATE TABLE \`${other}\`.refs (id INT PRIMARY KEY, c INT,
         CONSTRAINT refs_customer FOREIGN KEY (c) REFERENCES ${q('customers')} (id))`,
      `CREATE TABLE ${q('nokey')} (a INT, b TEXT)`,
      `CREATE TABLE ${q(WEIRD)} (\`co\`\`l\` INT PRIMARY KEY)`,
      `CREATE TABLE ${q('defaults')} (
         id INT AUTO_INCREMENT PRIMARY KEY,
         n_null INT NULL, n_nn INT NOT NULL, n_def INT DEFAULT 5, n_neg DECIMAL(5,2) DEFAULT -1.50,
         s_null VARCHAR(20) DEFAULT NULL, s_lit VARCHAR(20) DEFAULT 'abc', s_q VARCHAR(20) DEFAULT 'it''s',
         s_bs VARCHAR(20) DEFAULT 'a\\\\b', s_num VARCHAR(20) DEFAULT '5', s_empty VARCHAR(20) NOT NULL DEFAULT '',
         s_word VARCHAR(20) DEFAULT 'NULL',
         e ENUM('a','b') DEFAULT 'a', st SET('x','y') DEFAULT 'x,y', b1 BIT(1) DEFAULT b'1',
         bin BINARY(2) DEFAULT 'ab', d DATE DEFAULT '2020-01-02',
         ts TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
         dt DATETIME DEFAULT CURRENT_TIMESTAMP,
         ex VARCHAR(40) DEFAULT (concat('a','b')), j JSON DEFAULT ('{}'), tx TEXT,
         g INT AS (n_def * 2) VIRTUAL, gs INT AS (n_def + 1) STORED,
         f FLOAT DEFAULT 1.5, y YEAR DEFAULT 2024,
         c2 INT CHECK (c2 > 1)
       )`,
      `CREATE VIEW ${q('big_orders')} AS SELECT id, total FROM ${q('orders')} WHERE total > 100`,
      `CREATE FUNCTION ${q('twice')}(x INT) RETURNS INT DETERMINISTIC COMMENT 'doubles' RETURN x * 2`,
      `CREATE PROCEDURE ${q('noop')}() BEGIN END`,
      `CREATE TRIGGER ${q('orders_bi')} BEFORE INSERT ON ${q('orders')} FOR EACH ROW SET NEW.total = ABS(NEW.total)`,
      ...(mariadb ? [`CREATE SEQUENCE ${q('seq')} START WITH 10 INCREMENT BY 5`] : []),
    ]);
    session = await connectMysql(params(server, { database }), new AbortController().signal, server.flavor);
  });
  afterAll(async () => {
    await session?.close();
    await asRoot(server, [`DROP DATABASE IF EXISTS \`${other}\``, `DROP DATABASE IF EXISTS \`${database}\``]);
  });

  it('lists the databases and marks the system ones', async () => {
    expect(await session.introspector.databases()).toEqual(expect.arrayContaining([database, 'mysql']));
    const nodes = await session.introspector.objects({ database: null, schema: null });
    const byName = new Map(nodes.map((n) => [n.ref.name, n]));
    expect(byName.get(database)).toMatchObject({
      ref: { kind: 'database', name: database },
      isSystem: false,
    });
    for (const system of ['mysql', 'information_schema', 'performance_schema'])
      expect(byName.get(system)?.isSystem).toBe(true);
    expect(await session.introspector.schemas(database)).toEqual([]);
  });

  it('lists tables, views, routines, triggers and (MariaDB) sequences', async () => {
    const nodes = await session.introspector.objects({ database, schema: null });
    const names = nodes.map((n) => `${n.ref.kind}:${n.ref.name}`);
    expect(names).toEqual(
      expect.arrayContaining([
        'table:customers',
        'table:orders',
        `table:${WEIRD}`,
        'view:big_orders',
        'function:twice',
        'procedure:noop',
        'trigger:orders_bi',
      ]),
    );
    expect(names.includes('sequence:seq')).toBe(mariadb);
    const customers = nodes.find((n) => n.ref.name === 'customers');
    expect(customers).toMatchObject({ ref: { database, schema: null } });
    // Table comments come only from MySQL's data dictionary: MariaDB would open every table to read them.
    expect(customers?.comment).toBe(mariadb ? undefined : 'People who buy');
    expect(customers?.rowEstimate).toBeUndefined();
    expect(nodes.find((n) => n.ref.name === 'twice')?.comment).toBe('doubles');
    const onlyViews = await session.introspector.objects({ database, schema: null }, ['view']);
    expect(onlyViews.map((n) => n.ref.name)).toEqual(['big_orders']);
  });

  it('reads a table: columns, keys, indexes, comment and info', async () => {
    const s = await session.introspector.table(ref('customers'));
    expect(TableStructureSchema.parse(s)).toEqual(s);
    expect(s.primaryKey).toEqual(['id']);
    expect(s.comment).toBe('People who buy');
    const [id, email, name, mood] = s.columns;
    expect(id).toMatchObject({
      name: 'id',
      baseType: 'int',
      autoIncrement: true,
      isPrimaryKey: true,
      nullable: false,
    });
    expect(email).toMatchObject({ dataType: 'varchar(200)', length: 200, comment: 'login', nullable: false });
    expect(name).toMatchObject({ collation: 'utf8mb4_bin' });
    expect(mood).toMatchObject({ enumValues: ['ok', "b'ad", 'a\\b'], default: "'ok'" });
    expect(s.uniques).toEqual([{ name: 'email', columns: ['email'] }]);
    expect(s.indexes.find((i) => i.name === 'name_prefix')?.columns).toEqual([
      { name: 'name', expression: '`name`(10)', order: 'asc' },
    ]);
    expect(s.info).toMatchObject({ engine: 'InnoDB' });
    expect(s.info['collation']).toMatch(/^utf8mb4/);
    expect(s.referencedBy).toEqual(
      expect.arrayContaining([
        { schema: null, table: 'orders', name: 'orders_customer', columns: ['customer_id'] },
        { schema: other, table: 'refs', name: 'refs_customer', columns: ['c'] },
      ]),
    );
  });

  it('reads foreign keys, composite and descending indexes, checks and triggers', async () => {
    const s = await session.introspector.table(ref('orders'));
    expect(s.foreignKeys).toEqual([
      {
        name: 'orders_customer',
        columns: ['customer_id'],
        referencedSchema: null,
        referencedTable: 'customers',
        referencedColumns: ['id'],
        onUpdate: 'restrict',
        onDelete: 'cascade',
      },
    ]);
    expect(s.columns.find((c) => c.name === 'customer_id')?.foreignKey).toEqual({
      schema: null,
      table: 'customers',
      column: 'id',
    });
    // MariaDB keeps the display width.
    expect(s.columns.find((c) => c.name === 'id')?.dataType).toMatch(/^bigint(\(20\))? unsigned$/);
    expect(s.columns.find((c) => c.name === 'total')).toMatchObject({ precision: 10, scale: 2 });
    expect(s.columns.find((c) => c.name === 'placed')).toMatchObject({ precision: 3 });
    expect(s.indexes.find((i) => i.name === 'by_customer')?.columns).toEqual([
      { name: 'customer_id', expression: null, order: 'asc' },
      { name: 'placed', expression: null, order: 'desc' },
    ]);
    expect(s.checks).toEqual([{ name: 'total_positive', expression: '`total` >= 0' }]);
    expect(s.triggers).toEqual([
      expect.objectContaining({ name: 'orders_bi', timing: 'BEFORE', events: ['INSERT'], enabled: true }),
    ]);
  });

  it('normalizes defaults, generated columns and checks to the same text on every server', async () => {
    const s = await session.introspector.table(ref('defaults'));
    const defaults = Object.fromEntries(
      s.columns.filter((c) => c.name in DEFAULTS).map((c) => [c.name, c.default]),
    );
    expect(defaults).toEqual(DEFAULTS);
    expect(s.columns.find((c) => c.name === 'g')?.generated).toEqual({
      expression: '`n_def` * 2',
      stored: false,
    });
    expect(s.columns.find((c) => c.name === 'gs')?.generated).toEqual({
      expression: '`n_def` + 1',
      stored: true,
    });
    expect(s.columns.find((c) => c.name === 'j')).toMatchObject({ dataType: 'json', baseType: 'json' });
    expect(s.checks.map((c) => c.expression)).toEqual(['`c2` > 1']);
    expect(s.info['onUpdate.ts']).toBe('CURRENT_TIMESTAMP(6)');
  });

  it('reads a table whose name and column need quoting', async () => {
    const s = await session.introspector.table(ref(WEIRD));
    expect(s.primaryKey).toEqual(['co`l']);
    expect(await session.introspector.ddl(ref(WEIRD))).toContain('`we``ird');
  });

  it('reads a view with its definition', async () => {
    const s = await session.introspector.table(ref('big_orders', 'view'));
    expect(s.columns.map((c) => c.name)).toEqual(['id', 'total']);
    expect(s.definition).toMatch(/100/);
    expect(s.ref.kind).toBe('view');
  });

  it('rejects an unknown table with NOT_FOUND', async () => {
    await expect(session.introspector.table(ref('no_such_table'))).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('uses the current database when the ref has none', async () => {
    const s = await session.introspector.table(ref('nokey', 'table', null));
    expect(s.primaryKey).toBeNull();
    expect(s.uniques).toEqual([]);
  });

  it('gives DDL from SHOW CREATE for each kind', async () => {
    expect(await session.introspector.ddl(ref('customers'))).toMatch(/^CREATE TABLE `customers`/);
    expect(await session.introspector.ddl(ref('big_orders', 'view'))).toMatch(/VIEW `big_orders`/);
    expect(await session.introspector.ddl(ref('twice', 'function'))).toMatch(/FUNCTION `twice`/);
    expect(await session.introspector.ddl(ref('noop', 'procedure'))).toMatch(/PROCEDURE `noop`/);
    expect(await session.introspector.ddl(ref('orders_bi', 'trigger'))).toMatch(
      /TRIGGER (`[^`]+`\.)?`orders_bi`/,
    );
    if (mariadb) expect(await session.introspector.ddl(ref('seq', 'sequence'))).toMatch(/SEQUENCE `seq`/);
  });

  // ROB-107: the SQL export replays DDL on a session without ANSI_QUOTES, so it is read with backticks whatever the
  // session's sql_mode, which is left as it was.
  it.each(['ANSI', 'ANSI_QUOTES,NO_BACKSLASH_ESCAPES'])(
    'gives DDL with backtick-quoted names on a session in %s, leaving its sql_mode as it was',
    async (mode) => {
      const [[original]] = (await session.query('SELECT @@SESSION.sql_mode')) as [[string]];
      await session.execute(`SET SESSION sql_mode = '${mode}'`, options());
      try {
        const [[before]] = (await session.query('SELECT @@SESSION.sql_mode')) as [[string]];
        expect(before).toContain('ANSI_QUOTES');
        expect(await session.introspector.ddl(ref('customers'))).toMatch(/^CREATE TABLE `customers`/);
        expect(await session.introspector.ddl(ref('big_orders', 'view'))).toMatch(/VIEW `big_orders`/);
        const [[after]] = (await session.query('SELECT @@SESSION.sql_mode')) as [[string]];
        expect(after).toBe(before);
      } finally {
        await session.execute(`SET SESSION sql_mode = '${original}'`, options());
      }
    },
  );

  it('recreates each table from its DDL with the same structure', async () => {
    const copy = `${database}_copy`;
    await asRoot(server, [`CREATE DATABASE \`${copy}\``]);
    const target = await connectMysql(
      params(server, { database: copy }),
      new AbortController().signal,
      server.flavor,
    );
    try {
      for (const name of ['customers', 'orders', 'nokey', 'defaults', WEIRD]) {
        await target.execute(await session.introspector.ddl(ref(name)), options());
        const original = await session.introspector.table(ref(name));
        const recreated = await target.introspector.table(ref(name, 'table', copy));
        expect({ ...recreated, ref: null, info: null, referencedBy: null, triggers: null }).toEqual({
          ...original,
          ref: null,
          info: null,
          referencedBy: null,
          triggers: null,
        });
      }
    } finally {
      await target.close();
      await asRoot(server, [`DROP DATABASE IF EXISTS \`${copy}\``]);
    }
  });

  it('gives completion data: columns here, names only in other databases', async () => {
    const completion = await session.introspector.completion({ database, schema: null });
    expect(completion.defaultSchema).toBe(database);
    expect(completion.schemas).toEqual(expect.arrayContaining([database, other]));
    const customers = completion.tables.find((t) => t.schema === database && t.name === 'customers');
    expect(customers?.columns?.map((c) => c.name)).toEqual(['id', 'email', 'name', 'mood']);
    expect(completion.tables.find((t) => t.schema === other && t.name === 'refs')).toMatchObject({
      columns: null,
    });
    expect(completion.tables.some((t) => t.schema === 'mysql')).toBe(false);
    expect(completion.functions.filter((f) => f.schema !== null)).toEqual([
      { schema: database, name: 'twice', signature: null },
    ]);
    // The built-ins come without a schema (#71).
    expect(completion.functions).toContainEqual({ schema: null, name: 'ifnull', signature: null });
    expect(completion.truncated).toBe(false);
  });

  it('estimates row counts and has no user-defined types', async () => {
    expect(typeof (await session.introspector.estimateCount(ref('customers')))).toBe('number');
    expect(await session.introspector.estimateCount(ref('big_orders', 'view'))).toBeNull();
    expect(await session.introspector.types(database)).toEqual([]);
  });
});

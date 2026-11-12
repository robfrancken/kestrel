import type {
  ColumnDef,
  ColumnDefinition,
  FilterCondition,
  FilterGroup,
  ObjectRef,
  TableChange,
  TableStructure,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { mariadbDescriptor, mysqlDescriptor } from '../src';
import { createMysqlDialect } from '../src/dialect';

// WP 1.2 item 10: the SQL the MySQL and MariaDB dialects generate.

const mysql = createMysqlDialect({ flavor: 'mysql', version: 80043, noBackslashEscapes: false });
const mysqlNbe = createMysqlDialect({ flavor: 'mysql', version: 80043, noBackslashEscapes: true });
const portable = createMysqlDialect({ flavor: 'mysql', version: 80043, noBackslashEscapes: null });
const mariadb = createMysqlDialect({ flavor: 'mariadb', version: 110803, noBackslashEscapes: false });
const mysql57 = createMysqlDialect({ flavor: 'mysql', version: 50744, noBackslashEscapes: false });
const mariadb104 = createMysqlDialect({ flavor: 'mariadb', version: 100434, noBackslashEscapes: false });

const ref = (name = 't', database: string | null = 'db', kind: ObjectRef['kind'] = 'table'): ObjectRef => ({
  connectionId: '',
  database,
  schema: null,
  name,
  kind,
});

const def = (name: string, dataType: string, extra: Partial<ColumnDefinition> = {}): ColumnDefinition => ({
  name,
  dataType,
  nullable: true,
  default: { kind: 'none' },
  autoIncrement: false,
  comment: null,
  collation: null,
  ...extra,
});

const columnDef = (name: string, dataType: string, extra: Partial<ColumnDef> = {}): ColumnDef => ({
  name,
  ordinal: 1,
  dataType,
  baseType: dataType.replace(/\(.*$/, ''),
  length: null,
  precision: null,
  scale: null,
  nullable: true,
  default: null,
  autoIncrement: false,
  identity: null,
  generated: null,
  comment: null,
  collation: null,
  enumValues: null,
  isPrimaryKey: false,
  foreignKey: null,
  ...extra,
});

const structure = (columns: ColumnDef[], primaryKey: string[] | null = ['id']): TableStructure => ({
  ref: ref(),
  columns,
  primaryKey,
  indexes: [],
  foreignKeys: [],
  referencedBy: [],
  checks: [],
  uniques: [],
  triggers: [],
  comment: null,
  info: {},
  definition: null,
});

const cond = (
  column: string | null,
  operator: FilterCondition['operator'],
  value: FilterCondition['value'] = null,
) => ({ type: 'condition', id: 'c', enabled: true, column, operator, value }) as FilterCondition;
const and = (...items: FilterGroup['items']): FilterGroup => ({
  type: 'group',
  id: 'g',
  enabled: true,
  op: 'and',
  items,
});
const where = async (filter: FilterGroup) =>
  (
    await mysql.select({ ref: ref(), columns: null, filters: filter, sort: [], limit: 10, offset: 0 })
  ).replace(/^SELECT \* FROM `db`\.`t` WHERE (.*) LIMIT 10 OFFSET 0$/s, '$1');

describe('identity and quoting', () => {
  it('names the engine and its tools', () => {
    expect(mysql).toMatchObject({ engine: 'mysql', sqlToolsDialect: 'mysql', formatterLanguage: 'mysql' });
    expect(mariadb).toMatchObject({
      engine: 'mariadb',
      sqlToolsDialect: 'mariadb',
      formatterLanguage: 'mariadb',
    });
  });

  it('quotes identifiers with backticks, doubling backticks', () => {
    expect(mysql.quoteIdentifier('a`b')).toBe('`a``b`');
    expect(mysql.quoteIdentifier('Weird "Name" Tbl')).toBe('`Weird "Name" Tbl`');
  });

  it('qualifies with the database, never a schema', () => {
    expect(mysql.qualify(ref('t', 'db'))).toBe('`db`.`t`');
    expect(mysql.qualify(ref('t', null))).toBe('`t`');
  });
});

describe('literals', () => {
  it('writes scalars', () => {
    expect(mysql.literal(null)).toBe('NULL');
    expect(mysql.literal({ $default: true })).toBe('DEFAULT');
    expect(mysql.literal(true)).toBe('TRUE');
    expect(mysql.literal(false)).toBe('FALSE');
    expect(mysql.literal(42)).toBe('42');
    expect(mysql.literal(-1.5)).toBe('-1.5');
    expect(mysql.literal({ $t: 'bigint', v: '18446744073709551615' })).toBe('18446744073709551615');
    expect(mysql.literal({ $t: 'decimal', v: '-0.000000000000000000000000000001' })).toBe(
      '-0.000000000000000000000000000001',
    );
  });

  it('refuses numbers MySQL has no literal for, and malformed numeric text', () => {
    expect(() => mysql.literal(Number.NaN)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
    expect(() => mysql.literal(Number.POSITIVE_INFINITY)).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => mysql.literal({ $t: 'decimal', v: '1; DROP TABLE x' })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });

  it('escapes backslashes unless NO_BACKSLASH_ESCAPES is set', () => {
    const value = "it's C:\\path\0end";
    expect(mysql.literal(value)).toBe("'it''s C:\\\\path\\0end'");
    expect(mysqlNbe.literal(value)).toBe("'it''s C:\\path\0end'");
  });

  it('writes strings that read the same under every sql_mode for no session in particular', () => {
    // ROB-100: SQL text that leaves its session. Doubled quotes read the same everywhere; a backslash or a control
    // character makes the string UTF-8 hex with its character set.
    expect(portable.literal("it's")).toBe("'it''s'");
    expect(portable.literal('a\\b')).toBe("_utf8mb4 X'615c62'");
    expect(portable.literal('é\0')).toBe("_utf8mb4 X'c3a900'");
    expect(portable.literal('two\nlines')).toBe("_utf8mb4 X'74776f0a6c696e6573'");
    expect(portable.literal("x\\'); DROP TABLE t; -- ")).toBe(
      `_utf8mb4 X'${Buffer.from("x\\'); DROP TABLE t; -- ").toString('hex')}'`,
    );
    expect(portable.literal({ $t: 'json', v: '{"a":"b\\"c"}' })).toBe(
      `_utf8mb4 X'${Buffer.from('{"a":"b\\"c"}').toString('hex')}'`,
    );
    expect(portable.literal({ $t: 'other', v: 'C:\\x', typeName: 'SET' })).toBe("_utf8mb4 X'433a5c78'");
    expect(portable.literal({ $t: 'bytes', base64: Buffer.from([0, 255]).toString('base64') })).toBe(
      "X'00ff'",
    );
  });

  it('writes comments and ENUM values escaped for no session: they take a quoted string, not hex', async () => {
    const [sql] = (
      await portable.structure(
        { kind: 'alterTable', ref: ref(), changes: [{ kind: 'setComment', comment: "a\\'b" }] },
        null,
      )
    ).statements;
    expect(sql).toBe("ALTER TABLE `db`.`t` COMMENT = 'a\\\\''b'");
  });

  it('writes binary as X…', () => {
    expect(mysql.literal({ $t: 'bytes', base64: Buffer.from([0, 255, 16]).toString('base64') })).toBe(
      "X'00ff10'",
    );
    expect(mysql.literal({ $t: 'binary', size: 2, hex: 'abcd' })).toBe("X'abcd'");
    expect(() => mysql.literal({ $t: 'binary', size: 100, hex: 'abcd' })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(mysql.literal({ $t: 'other', v: '0000000001', typeName: 'GEOMETRY' })).toBe("X'0000000001'");
  });

  it('writes dates, times and JSON as strings', () => {
    expect(mysql.literal({ $t: 'date', v: '0000-00-00' })).toBe("'0000-00-00'");
    expect(mysql.literal({ $t: 'timestamp', v: '2026-01-02 03:04:05.123456', tz: false })).toBe(
      "'2026-01-02 03:04:05.123456'",
    );
    expect(mysql.literal({ $t: 'json', v: '{"a":"b\'c"}' })).toBe('\'{"a":"b\'\'c"}\'');
  });
});

describe('select and count', () => {
  it('selects with LIMIT n OFFSET m and ORDER BY', () => {
    expect(
      mysql.select({
        ref: ref(),
        columns: ['id', 'na`me'],
        filters: null,
        sort: [
          { column: 'id', direction: 'desc' },
          { column: 'na`me', direction: 'asc' },
        ],
        limit: 50,
        offset: 100,
      }),
    ).toBe('SELECT `id`, `na``me` FROM `db`.`t` ORDER BY `id` DESC, `na``me` ASC LIMIT 50 OFFSET 100');
  });

  it('counts with the same filters', () => {
    expect(mysql.count({ ref: ref(), filters: and(cond('a', 'gt', 1)) })).toBe(
      'SELECT COUNT(*) FROM `db`.`t` WHERE `a` > 1',
    );
    expect(mysql.count({ ref: ref(), filters: null })).toBe('SELECT COUNT(*) FROM `db`.`t`');
  });

  it('writes each comparison', async () => {
    expect(await where(and(cond('a', 'eq', 1)))).toBe('`a` = 1');
    expect(await where(and(cond('a', 'eq', null)))).toBe('`a` IS NULL');
    expect(await where(and(cond('a', 'neq', 'x')))).toBe("`a` <> 'x'");
    expect(await where(and(cond('a', 'lte', 2), cond('b', 'gte', 3)))).toBe('`a` <= 2 AND `b` >= 3');
    expect(await where(and(cond('a', 'in', [1, 2])))).toBe('`a` IN (1, 2)');
    expect(await where(and(cond('a', 'in', [])))).toBe('FALSE');
    expect(await where(and(cond('a', 'notIn', [])))).toBe('TRUE');
    expect(await where(and(cond('a', 'between', [1, 5])))).toBe('`a` BETWEEN 1 AND 5');
    expect(await where(and(cond('a', 'isTrue')))).toBe('`a` IS TRUE');
    expect(await where(and(cond('a', 'isFalse')))).toBe('`a` IS FALSE');
    expect(await where(and(cond('a', 'isEmpty')))).toBe("CAST(`a` AS CHAR CHARACTER SET utf8mb4) = ''");
    expect(await where(and({ ...cond(null, 'raw'), rawSql: '`a` > 1 OR 1' }))).toBe('(`a` > 1 OR 1)');
  });

  it('makes contains-style operators case-insensitive under any collation, escaping LIKE wildcards', async () => {
    expect(await where(and(cond('a', 'contains', '50%_o!ff')))).toBe(
      "LOWER(CAST(`a` AS CHAR CHARACTER SET utf8mb4)) LIKE LOWER('%50!%!_o!!ff%') COLLATE utf8mb4_bin ESCAPE '!'",
    );
    expect(await where(and(cond('a', 'startsWith', 'x')))).toContain("LIKE LOWER('x%')");
    expect(await where(and(cond('a', 'endsWith', 'x')))).toContain("LIKE LOWER('%x')");
    expect(await where(and(cond('a', 'notContains', 'x')))).toContain("NOT LIKE LOWER('%x%')");
  });

  it('nests groups and skips disabled items and empty groups', async () => {
    const filter: FilterGroup = and(
      { type: 'group', id: 'o', enabled: true, op: 'or', items: [cond('a', 'eq', 1), cond('a', 'eq', 2)] },
      { ...cond('b', 'eq', 3), enabled: false },
      { type: 'group', id: 'e', enabled: true, op: 'or', items: [] },
      { type: 'group', id: 'd', enabled: false, op: 'or', items: [cond('c', 'eq', 1)] },
      cond('d', 'isNotNull'),
    );
    expect(await where(filter)).toBe('(`a` = 1 OR `a` = 2) AND `d` IS NOT NULL');
  });
});

describe('rowChanges', () => {
  const s = structure([columnDef('id', 'int', { isPrimaryKey: true }), columnDef('name', 'varchar(100)')]);
  const input = (changes: Parameters<typeof mysql.rowChanges>[0]['changes'], returning = true) => ({
    ref: ref(),
    structure: s,
    keyColumns: ['id'],
    changes,
    returning,
  });

  it('never adds RETURNING on MySQL: the core re-selects by key or lastInsertId', () => {
    expect(
      mysql.rowChanges(input([{ op: 'insert', values: { id: { $default: true }, name: "o'brien" } }])),
    ).toEqual(["INSERT INTO `db`.`t` (`id`, `name`) VALUES (DEFAULT, 'o''brien')"]);
  });

  it('uses INSERT … RETURNING * and DELETE … RETURNING * on MariaDB 10.5+, not UPDATE', () => {
    expect(
      mariadb.rowChanges(
        input([
          { op: 'insert', values: { id: 1, name: 'a' } },
          { op: 'update', key: { id: 1 }, set: { name: null } },
          { op: 'delete', key: { id: 1 } },
        ]),
      ),
    ).toEqual([
      "INSERT INTO `db`.`t` (`id`, `name`) VALUES (1, 'a') RETURNING *",
      'UPDATE `db`.`t` SET `name` = NULL WHERE `id` = 1 LIMIT 1',
      'DELETE FROM `db`.`t` WHERE `id` = 1 LIMIT 1 RETURNING *',
    ]);
    expect(mariadb.rowChanges(input([{ op: 'delete', key: { id: 1 } }], false))).toEqual([
      'DELETE FROM `db`.`t` WHERE `id` = 1 LIMIT 1',
    ]);
    expect(mariadb104.rowChanges(input([{ op: 'insert', values: { id: 1 } }]))).toEqual([
      'INSERT INTO `db`.`t` (`id`) VALUES (1)',
    ]);
  });

  it('matches NULL key values with IS NULL and inserts an empty row', () => {
    expect(mysql.rowChanges(input([{ op: 'delete', key: { id: 1, name: null } }]))).toEqual([
      'DELETE FROM `db`.`t` WHERE `id` = 1 AND `name` IS NULL LIMIT 1',
    ]);
    expect(mysql.rowChanges(input([{ op: 'insert', values: {} }]))).toEqual([
      'INSERT INTO `db`.`t` () VALUES ()',
    ]);
  });
});

describe('structure', () => {
  const warning = 'MySQL commits each schema change immediately';
  const current = structure([
    columnDef('id', 'int', { isPrimaryKey: true, nullable: false, autoIncrement: true }),
    columnDef('name', 'varchar(100)', {
      nullable: false,
      default: "'x'",
      comment: "it's",
      collation: 'utf8mb4_bin',
    }),
  ]);
  const alter = async (d: typeof mysql, changes: TableChange[], now: TableStructure | null = current) =>
    d.structure({ kind: 'alterTable', ref: ref(), changes }, now);

  it('creates a table with keys, checks, comment and table options', () => {
    const result = mysql.structure(
      {
        kind: 'createTable',
        table: {
          database: 'db',
          schema: null,
          name: 't',
          columns: [
            def('id', 'int unsigned', { nullable: false, autoIncrement: true }),
            def('email', 'varchar(200)', { nullable: false, comment: 'login', collation: 'utf8mb4_bin' }),
            def('created', 'datetime(6)', { default: { kind: 'expression', sql: 'CURRENT_TIMESTAMP(6)' } }),
            def('code', 'varchar(36)', { default: { kind: 'expression', sql: 'uuid()' } }),
            def('n', 'int', { default: { kind: 'literal', value: 5 } }),
            def('s', 'varchar(5)', { default: { kind: 'null' } }),
          ],
          primaryKey: ['id'],
          indexes: [{ name: 'by_created', columns: [{ name: 'created', order: 'desc' }], unique: false }],
          foreignKeys: [
            {
              name: 't_parent',
              columns: ['n'],
              referencedSchema: null,
              referencedTable: 'parent',
              referencedColumns: ['id'],
              onUpdate: 'noAction',
              onDelete: 'setNull',
            },
          ],
          checks: [{ name: 'n_positive', expression: '`n` > 0' }],
          uniques: [{ name: null, columns: ['email'] }],
          comment: 'People',
          options: { ENGINE: 'InnoDB', 'DEFAULT CHARSET': 'utf8mb4', COLLATE: 'utf8mb4_0900_ai_ci' },
        },
      },
      null,
    );
    expect(result).toEqual({
      statements: [
        'CREATE TABLE `db`.`t` (\n' +
          '  `id` int unsigned NOT NULL AUTO_INCREMENT,\n' +
          "  `email` varchar(200) COLLATE utf8mb4_bin NOT NULL COMMENT 'login',\n" +
          '  `created` datetime(6) NULL DEFAULT CURRENT_TIMESTAMP(6),\n' +
          '  `code` varchar(36) NULL DEFAULT (uuid()),\n' +
          '  `n` int NULL DEFAULT 5,\n' +
          '  `s` varchar(5) NULL DEFAULT NULL,\n' +
          '  PRIMARY KEY (`id`),\n' +
          '  UNIQUE KEY (`email`),\n' +
          '  KEY `by_created` (`created` DESC),\n' +
          '  CONSTRAINT `t_parent` FOREIGN KEY (`n`) REFERENCES `db`.`parent` (`id`) ON DELETE SET NULL ON UPDATE NO ACTION,\n' +
          '  CONSTRAINT `n_positive` CHECK (`n` > 0)\n' +
          ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='People'",
      ],
      warnings: [warning],
      transactional: false,
    });
  });

  it('refuses table options that are not plain names', () => {
    expect(() =>
      mysql.structure(
        {
          kind: 'createTable',
          table: {
            database: null,
            schema: null,
            name: 't',
            columns: [def('id', 'int')],
            primaryKey: null,
            indexes: [],
            foreignKeys: [],
            checks: [],
            uniques: [],
            comment: null,
            options: { ENGINE: 'InnoDB; DROP TABLE x' },
          },
        },
        null,
      ),
    ).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
  });

  it("merges one table's changes into a single ALTER TABLE, with FIRST and AFTER", async () => {
    expect(
      (
        await alter(mysql, [
          { kind: 'addColumn', column: def('a', 'int'), after: null },
          { kind: 'addColumn', column: def('b', 'int'), after: 'id' },
          { kind: 'addColumn', column: def('c', 'int') },
          { kind: 'dropIndex', name: 'old' },
          { kind: 'addIndex', index: { name: 'ix', columns: [{ name: 'name' }], unique: true } },
          { kind: 'setComment', comment: 'new' },
        ])
      ).statements,
    ).toEqual([
      'ALTER TABLE `db`.`t` ADD COLUMN `a` int NULL FIRST, ADD COLUMN `b` int NULL AFTER `id`, ' +
        "ADD COLUMN `c` int NULL, DROP INDEX `old`, ADD UNIQUE INDEX `ix` (`name`), COMMENT = 'new'",
    ]);
  });

  it('starts a new ALTER TABLE when a change uses a column an earlier one added, renamed or dropped', async () => {
    expect(
      (
        await alter(mysql, [
          { kind: 'addColumn', column: def('note', 'varchar(200)') },
          { kind: 'renameColumn', name: 'note', newName: 'memo' },
          { kind: 'dropColumn', name: 'memo' },
        ])
      ).statements,
    ).toEqual([
      'ALTER TABLE `db`.`t` ADD COLUMN `note` varchar(200) NULL',
      'ALTER TABLE `db`.`t` RENAME COLUMN `note` TO `memo`',
      'ALTER TABLE `db`.`t` DROP COLUMN `memo`',
    ]);
  });

  it('modifies a column with its full definition, and changes it when it is renamed too', async () => {
    const column = def('name', 'varchar(200)', { nullable: false, default: { kind: 'literal', value: 'y' } });
    expect((await alter(mysql, [{ kind: 'alterColumn', name: 'name', column }])).statements).toEqual([
      "ALTER TABLE `db`.`t` MODIFY COLUMN `name` varchar(200) NOT NULL DEFAULT 'y'",
    ]);
    expect(
      (await alter(mysql, [{ kind: 'alterColumn', name: 'name', column: { ...column, name: 'title' } }]))
        .statements,
    ).toEqual(["ALTER TABLE `db`.`t` CHANGE COLUMN `name` `title` varchar(200) NOT NULL DEFAULT 'y'"]);
  });

  it('renames with RENAME COLUMN on MySQL 8+ and MariaDB 10.5+, else CHANGE with the current definition', async () => {
    const rename = [{ kind: 'renameColumn' as const, name: 'name', newName: 'title' }];
    expect((await alter(mysql, rename)).statements).toEqual([
      'ALTER TABLE `db`.`t` RENAME COLUMN `name` TO `title`',
    ]);
    expect((await alter(mariadb, rename)).statements).toEqual([
      'ALTER TABLE `db`.`t` RENAME COLUMN `name` TO `title`',
    ]);
    const change =
      "ALTER TABLE `db`.`t` CHANGE COLUMN `name` `title` varchar(100) COLLATE utf8mb4_bin NOT NULL DEFAULT 'x' COMMENT 'it''s'";
    expect((await alter(mysql57, rename)).statements).toEqual([change]);
    expect((await alter(mariadb104, rename)).statements).toEqual([change]);
    await expect(alter(mysql57, rename, null)).rejects.toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });

  it('drops checks with DROP CHECK on MySQL and DROP CONSTRAINT on MariaDB', async () => {
    expect((await alter(mysql, [{ kind: 'dropCheck', name: 'c' }])).statements).toEqual([
      'ALTER TABLE `db`.`t` DROP CHECK `c`',
    ]);
    expect((await alter(mariadb, [{ kind: 'dropCheck', name: 'c' }])).statements).toEqual([
      'ALTER TABLE `db`.`t` DROP CONSTRAINT `c`',
    ]);
  });

  it('writes keys, foreign keys, checks and uniques', async () => {
    expect(
      (
        await alter(mysql, [
          { kind: 'setPrimaryKey', columns: ['id', 'name'] },
          {
            kind: 'addForeignKey',
            foreignKey: {
              name: null,
              columns: ['name'],
              referencedSchema: 'other',
              referencedTable: 'p',
              referencedColumns: ['n'],
              onUpdate: 'cascade',
              onDelete: 'restrict',
            },
          },
          { kind: 'dropForeignKey', name: 'fk' },
          { kind: 'addCheck', name: null, expression: '`id` > 0' },
          { kind: 'addUnique', name: 'u', columns: ['name'] },
          { kind: 'dropUnique', name: 'u2' },
        ])
      ).statements,
    ).toEqual([
      'ALTER TABLE `db`.`t` DROP PRIMARY KEY, ADD PRIMARY KEY (`id`, `name`), ' +
        'ADD FOREIGN KEY (`name`) REFERENCES `other`.`p` (`n`) ON DELETE RESTRICT ON UPDATE CASCADE, ' +
        'DROP FOREIGN KEY `fk`, ADD CHECK (`id` > 0), ADD UNIQUE KEY `u` (`name`), DROP INDEX `u2`',
    ]);
    expect((await alter(mysql, [{ kind: 'setPrimaryKey', columns: null }])).statements).toEqual([
      'ALTER TABLE `db`.`t` DROP PRIMARY KEY',
    ]);
  });

  it('drops, truncates and renames objects, and creates databases', async () => {
    const ops = async (d: typeof mysql, op: Parameters<typeof mysql.structure>[0]) =>
      (await d.structure(op, null)).statements;
    expect(await ops(mysql, { kind: 'dropObject', ref: ref(), cascade: false })).toEqual([
      'DROP TABLE `db`.`t`',
    ]);
    expect(await ops(mysql, { kind: 'dropObject', ref: ref('v', 'db', 'view'), cascade: false })).toEqual([
      'DROP VIEW `db`.`v`',
    ]);
    expect(await ops(mysql, { kind: 'dropObject', ref: ref('f', 'db', 'function'), cascade: false })).toEqual(
      ['DROP FUNCTION `db`.`f`'],
    );
    expect(
      await ops(mariadb, { kind: 'dropObject', ref: ref('s', 'db', 'sequence'), cascade: false }),
    ).toEqual(['DROP SEQUENCE `db`.`s`']);
    expect(
      await ops(mysql, { kind: 'dropObject', ref: ref('db', null, 'database'), cascade: false }),
    ).toEqual(['DROP DATABASE `db`']);
    expect(
      await ops(mysql, { kind: 'truncateTable', ref: ref(), restartIdentity: true, cascade: false }),
    ).toEqual(['TRUNCATE TABLE `db`.`t`']);
    expect(await ops(mysql, { kind: 'renameObject', ref: ref(), newName: 'u' })).toEqual([
      'RENAME TABLE `db`.`t` TO `db`.`u`',
    ]);
    expect(
      await ops(mysql, {
        kind: 'createDatabase',
        name: 'n',
        options: { charset: 'utf8mb4', collate: 'utf8mb4_bin' },
      }),
    ).toEqual(['CREATE DATABASE `n` CHARACTER SET utf8mb4 COLLATE utf8mb4_bin']);
    await expect(ops(mysql, { kind: 'createSchema', database: 'db', name: 's' })).rejects.toThrow(
      expect.objectContaining({ code: 'UNSUPPORTED' }),
    );
    expect((await mysql.structure({ kind: 'dropObject', ref: ref(), cascade: true }, null)).warnings).toEqual(
      [warning, 'MySQL ignores CASCADE: drop the referencing objects first.'],
    );
  });
});

describe('explain, types and descriptors', () => {
  it('explains with EXPLAIN', () => {
    expect(mysql.explain('SELECT 1')).toBe('EXPLAIN SELECT 1');
  });

  it('has a type catalog with each category, and MariaDB extras', () => {
    const names = mysql.typeCatalog().map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'int',
        'bigint',
        'decimal',
        'varchar',
        'json',
        'datetime',
        'blob',
        'enum',
        'geometry',
      ]),
    );
    expect(mariadb.typeCatalog().map((t) => t.name)).toEqual(expect.arrayContaining(['inet6', 'uuid']));
    expect(names).not.toContain('inet6');
  });

  it('builds the dialect from the session’s server facts', () => {
    const nbe = mysqlDescriptor.createDialect({
      version: '8.0.43',
      versionNumber: 80043,
      flavor: 'mysql',
      sqlMode: 'STRICT_TRANS_TABLES,NO_BACKSLASH_ESCAPES',
    } as never);
    expect(nbe.literal('a\\b')).toBe("'a\\b'");
    // A session's facts without sql_mode read as the default, escaping mode; no facts at all is SQL for no session
    // in particular, written to read the same under every mode (ROB-100).
    expect(
      mysqlDescriptor
        .createDialect({ version: '8.0.43', versionNumber: 80043, flavor: 'mysql' })
        .literal('a\\b'),
    ).toBe("'a\\\\b'");
    expect(mysqlDescriptor.createDialect(null).literal('a\\b')).toBe("_utf8mb4 X'615c62'");
    expect(mariadbDescriptor.createDialect(null).engine).toBe('mariadb');
  });
});

describe('parameterStyle (WP 5.13)', () => {
  it('binds ? placeholders on MySQL and MariaDB', () => {
    expect(mysql.parameterStyle).toBe('questionMark');
    expect(mariadb.parameterStyle).toBe('questionMark');
  });
});

describe('kill (WP 5.10)', () => {
  const rds = createMysqlDialect({
    flavor: 'mysql',
    version: 80043,
    noBackslashEscapes: false,
    managed: 'rds',
  });
  const rdsMariadb = createMysqlDialect({
    flavor: 'mariadb',
    version: 110803,
    noBackslashEscapes: false,
    managed: 'rds',
  });

  it('writes KILL QUERY / KILL CONNECTION with an integer', () => {
    expect(mysql.kill?.({ processId: '4101', mode: 'query' })).toBe('KILL QUERY 4101');
    expect(mysql.kill?.({ processId: '4101', mode: 'connection' })).toBe('KILL CONNECTION 4101');
    expect(mariadb.kill?.({ processId: '4101', mode: 'connection' })).toBe('KILL CONNECTION 4101');
    // Thread ids are unsigned 64-bit.
    expect(mysql.kill?.({ processId: '18446744073709551615', mode: 'query' })).toBe(
      'KILL QUERY 18446744073709551615',
    );
  });

  it('ignores the backend start, which KILL cannot bind', () => {
    expect(
      mysql.kill?.({ processId: '4101', mode: 'query', backendStartedAt: '2026-10-22T10:00:00.000Z' }),
    ).toBe('KILL QUERY 4101');
  });

  it('on RDS, kill calls mysql.rds_kill_query / mysql.rds_kill', () => {
    expect(rds.kill?.({ processId: '4101', mode: 'query' })).toBe('CALL mysql.rds_kill_query(4101)');
    expect(rds.kill?.({ processId: '4101', mode: 'connection' })).toBe('CALL mysql.rds_kill(4101)');
    expect(rdsMariadb.kill?.({ processId: '4101', mode: 'connection' })).toBe('CALL mysql.rds_kill(4101)');
  });

  it.each([
    '4101; DROP TABLE x',
    '-1',
    '0',
    '0x10',
    '1e3',
    ' 4101',
    '4101 ',
    '',
    '18446744073709551616',
    '123456789012345678901',
  ])('refuses %j as a thread id', (processId) => {
    expect(() => mysql.kill?.({ processId, mode: 'connection' })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });

  it('builds a dialect for RDS from the descriptor', () => {
    const server = { version: '8.0.43', versionNumber: 80043, flavor: 'mysql', managed: 'rds' as const };
    expect(mysqlDescriptor.createDialect(server).kill?.({ processId: '7', mode: 'query' })).toBe(
      'CALL mysql.rds_kill_query(7)',
    );
    expect(
      mysqlDescriptor.createDialect({ ...server, managed: null }).kill?.({ processId: '7', mode: 'query' }),
    ).toBe('KILL QUERY 7');
  });
});

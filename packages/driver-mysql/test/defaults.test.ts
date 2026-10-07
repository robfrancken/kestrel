import { describe, expect, it } from 'vitest';

import {
  generatedOf,
  normalizeDefault,
  normalizeExpression,
  onUpdateOf,
  parseEnumValues,
} from '../src/introspect/defaults';

// WP 1.2 item 9: information_schema.COLUMNS reports defaults differently on each flavour. The raw inputs below were
// captured from the Docker servers (MySQL 8.0 and 9, MariaDB 10.11 and 11.8) for the same CREATE TABLE; both flavours
// must normalize to the same SQL-expression text.

interface Case {
  name: string;
  dataType: string;
  mysql: [raw: string | null, extra: string];
  mariadb: [raw: string | null, extra: string];
  expected: string | null;
}

const cases: Case[] = [
  { name: 'no default', dataType: 'int', mysql: [null, ''], mariadb: [null, ''], expected: null },
  { name: 'DEFAULT NULL', dataType: 'int', mysql: [null, ''], mariadb: ['NULL', ''], expected: null },
  { name: 'integer', dataType: 'int', mysql: ['5', ''], mariadb: ['5', ''], expected: '5' },
  { name: 'decimal', dataType: 'decimal', mysql: ['-1.50', ''], mariadb: ['-1.50', ''], expected: '-1.50' },
  { name: 'float', dataType: 'float', mysql: ['1.5', ''], mariadb: ['1.5', ''], expected: '1.5' },
  { name: 'year', dataType: 'year', mysql: ['2024', ''], mariadb: ['2024', ''], expected: '2024' },
  { name: 'string', dataType: 'varchar', mysql: ['abc', ''], mariadb: ["'abc'", ''], expected: "'abc'" },
  { name: 'quote', dataType: 'varchar', mysql: ["it's", ''], mariadb: ["'it''s'", ''], expected: "'it''s'" },
  {
    name: 'backslash',
    dataType: 'varchar',
    mysql: ['a\\b', ''],
    mariadb: ["'a\\\\b'", ''],
    expected: "'a\\\\b'",
  },
  {
    name: 'newline',
    dataType: 'varchar',
    mysql: ['x\ny', ''],
    mariadb: ["'x\\ny'", ''],
    expected: "'x\\ny'",
  },
  {
    name: 'digits in a string',
    dataType: 'varchar',
    mysql: ['5', ''],
    mariadb: ["'5'", ''],
    expected: "'5'",
  },
  { name: 'empty string', dataType: 'varchar', mysql: ['', ''], mariadb: ["''", ''], expected: "''" },
  {
    name: "the string 'NULL'",
    dataType: 'varchar',
    mysql: ['NULL', ''],
    mariadb: ["'NULL'", ''],
    expected: "'NULL'",
  },
  { name: 'enum', dataType: 'enum', mysql: ['a', ''], mariadb: ["'a'", ''], expected: "'a'" },
  { name: 'set', dataType: 'set', mysql: ['x,y', ''], mariadb: ["'x,y'", ''], expected: "'x,y'" },
  { name: 'bit', dataType: 'bit', mysql: ["b'1'", ''], mariadb: ["b'1'", ''], expected: "b'1'" },
  {
    name: 'binary (MariaDB 10.11 quotes the bytes)',
    dataType: 'binary',
    mysql: ['0x6162', ''],
    mariadb: ["'ab'", ''],
    expected: "X'6162'",
  },
  {
    name: 'binary (MariaDB 11.8 writes hex)',
    dataType: 'binary',
    mysql: ['0x6162', ''],
    mariadb: ["x'6162'", ''],
    expected: "X'6162'",
  },
  {
    name: 'date',
    dataType: 'date',
    mysql: ['2020-01-02', ''],
    mariadb: ["'2020-01-02'", ''],
    expected: "'2020-01-02'",
  },
  {
    name: 'CURRENT_TIMESTAMP',
    dataType: 'datetime',
    mysql: ['CURRENT_TIMESTAMP', 'DEFAULT_GENERATED'],
    mariadb: ['current_timestamp()', ''],
    expected: 'CURRENT_TIMESTAMP',
  },
  {
    name: 'CURRENT_TIMESTAMP(6) with ON UPDATE',
    dataType: 'timestamp',
    mysql: ['CURRENT_TIMESTAMP(6)', 'DEFAULT_GENERATED on update CURRENT_TIMESTAMP(6)'],
    mariadb: ['current_timestamp(6)', 'on update current_timestamp(6)'],
    expected: 'CURRENT_TIMESTAMP(6)',
  },
  {
    name: 'expression with string literals',
    dataType: 'varchar',
    mysql: ["concat(_utf8mb4\\'a\\',_utf8mb4\\'b\\')", 'DEFAULT_GENERATED'],
    mariadb: ["concat('a','b')", ''],
    expected: "concat('a','b')",
  },
  {
    name: 'JSON expression',
    dataType: 'json',
    mysql: ["_utf8mb4\\'{}\\'", 'DEFAULT_GENERATED'],
    mariadb: ["'{}'", ''],
    expected: "'{}'",
  },
  {
    name: 'generated column',
    dataType: 'int',
    mysql: [null, 'VIRTUAL GENERATED'],
    mariadb: ['NULL', 'VIRTUAL GENERATED'],
    expected: null,
  },
];

describe('normalizeDefault', () => {
  it.each(cases)('$name: both flavours give $expected', ({ dataType, mysql, mariadb, expected }) => {
    expect(normalizeDefault('mysql', mysql[0], mysql[1], dataType)).toBe(expected);
    expect(normalizeDefault('mariadb', mariadb[0], mariadb[1], dataType)).toBe(expected);
  });

  it('keeps a MySQL expression default that has no string literal', () => {
    expect(normalizeDefault('mysql', 'uuid()', 'DEFAULT_GENERATED', 'varchar')).toBe('uuid()');
    expect(normalizeDefault('mariadb', 'uuid()', '', 'varchar')).toBe('uuid()');
  });
});

describe('normalizeExpression', () => {
  it("strips the parentheses MySQL adds around a generated expression or check, and only MySQL's", () => {
    expect(normalizeExpression('mysql', '(`n_def` * 2)')).toBe('`n_def` * 2');
    expect(normalizeExpression('mariadb', '`n_def` * 2')).toBe('`n_def` * 2');
    expect(normalizeExpression('mysql', '((`a` > 0))')).toBe('(`a` > 0)');
    expect(normalizeExpression('mariadb', '(`a` > 0)')).toBe('(`a` > 0)');
    expect(normalizeExpression('mysql', '(`a` > 0) and (`b` > 0)')).toBe('(`a` > 0) and (`b` > 0)');
  });

  it('unescapes quotes and drops charset introducers in MySQL expressions, but not inside strings', () => {
    expect(normalizeExpression('mysql', "(`c` <> _utf8mb4\\'x\\')")).toBe("`c` <> 'x'");
    expect(normalizeExpression('mysql', "concat(_utf8mb4\\' _latin1\\',`c`)")).toBe("concat(' _latin1',`c`)");
    expect(normalizeExpression('mysql', "(_utf8mb4\\'a\\\\\\\\b\\')")).toBe("'a\\\\b'");
  });
});

describe('EXTRA and COLUMN_TYPE', () => {
  it('reads ON UPDATE from EXTRA on both flavours', () => {
    expect(onUpdateOf('DEFAULT_GENERATED on update CURRENT_TIMESTAMP(6)')).toBe('CURRENT_TIMESTAMP(6)');
    expect(onUpdateOf('on update current_timestamp(6)')).toBe('CURRENT_TIMESTAMP(6)');
    expect(onUpdateOf('on update current_timestamp()')).toBe('CURRENT_TIMESTAMP');
    expect(onUpdateOf('auto_increment')).toBeNull();
  });

  it('reads generated columns from EXTRA', () => {
    expect(generatedOf('VIRTUAL GENERATED')).toEqual({ stored: false });
    expect(generatedOf('STORED GENERATED')).toEqual({ stored: true });
    expect(generatedOf('DEFAULT_GENERATED')).toBeNull();
    expect(generatedOf('auto_increment')).toBeNull();
  });

  it('parses enum and set values, with quotes and commas inside them', () => {
    expect(parseEnumValues("enum('a','b''c')")).toEqual(['a', "b'c"]);
    expect(parseEnumValues("set('x','y,z')")).toEqual(['x', 'y,z']);
    expect(parseEnumValues("enum('a\\\\b','')")).toEqual(['a\\b', '']);
    expect(parseEnumValues('varchar(20)')).toBeNull();
  });
});

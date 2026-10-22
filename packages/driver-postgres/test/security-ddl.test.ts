import { PASSWORD_MASK, type ObjectRef, type PrivilegeGrant, type SecurityOperation } from '@suite/contracts';
import { splitStatements } from '@suite/sql-tools';
import { describe, expect, it } from 'vitest';

import { postgresDialectFor } from '../src/dialect';
import { stringLiteral } from '../src/dialect/quote';
import { securityPostgres } from '../src/security/ddl';
import { scramVerifier } from '../src/security/scram';

// Dialect.security on Postgres (WP 5.11 plan §2.2 and §2.6, Task 2.2): names quoted, values through literals, only
// the privileges the version lists, and a password sent as a SCRAM verifier the driver computes, masked in display.

const SALT = Buffer.alloc(16, 9);
const PG16 = 160000;

const build = (op: SecurityOperation, versionNumber: number | null = 180000, iterations?: number | null) =>
  securityPostgres(op, {
    literal: (text) => stringLiteral(text, true),
    versionNumber,
    salt: () => SALT,
    ...(iterations === undefined ? {} : { iterations }),
  });
const sql = (op: SecurityOperation, versionNumber?: number | null) =>
  build(op, versionNumber).statements.map((statement) => statement.sql);
const display = (op: SecurityOperation, versionNumber?: number | null) =>
  build(op, versionNumber).statements.map((statement) => statement.display);
const refused = (op: SecurityOperation, versionNumber?: number | null) =>
  expect(() => build(op, versionNumber)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));

const table: ObjectRef = {
  connectionId: '',
  database: 'shop',
  schema: 'public',
  name: 'orders',
  kind: 'table',
};
const grant = (patch: Partial<PrivilegeGrant> = {}): PrivilegeGrant => ({
  principal: { name: 'app' },
  privilege: 'SELECT',
  grantable: false,
  grantor: null,
  object: { kind: 'object', ref: table },
  ...patch,
});
const role = (name = 'app') => ({ name, kind: 'user' as const, canLogin: true, attributes: {} });

describe('passwords', () => {
  const verifier = `'${scramVerifier('pencil', SALT)}'`;

  it('sends a SCRAM verifier, never the password, and masks it in display text', () => {
    const op: SecurityOperation = { kind: 'setPassword', name: 'app', password: 'pencil' };
    expect(sql(op)).toEqual([`ALTER ROLE "app" WITH PASSWORD ${verifier}`]);
    expect(display(op)).toEqual([`ALTER ROLE "app" WITH PASSWORD ${PASSWORD_MASK}`]);
    expect(build(op).warnings).toEqual([]);
  });

  it('creates a role with its attributes and a verifier', () => {
    const op: SecurityOperation = {
      kind: 'createPrincipal',
      principal: {
        ...role(),
        attributes: { createdb: true, connectionLimit: 5, validUntil: '2027-01-01T00:00:00Z' },
        password: 'pencil',
      },
    };
    const [statement] = build(op).statements;
    expect(statement?.sql).toBe(
      `CREATE ROLE "app" WITH LOGIN CREATEDB CONNECTION LIMIT 5 VALID UNTIL '2027-01-01T00:00:00Z' PASSWORD ${verifier}`,
    );
    expect(statement?.display).toBe(
      `CREATE ROLE "app" WITH LOGIN CREATEDB CONNECTION LIMIT 5 VALID UNTIL '2027-01-01T00:00:00Z' PASSWORD ${PASSWORD_MASK}`,
    );
  });

  it('sends any ASCII password as a verifier, control characters included (review of #227)', () => {
    const op: SecurityOperation = { kind: 'setPassword', name: 'app', password: 'tab\there' };
    expect(sql(op)).toEqual([`ALTER ROLE "app" WITH PASSWORD '${scramVerifier('tab\there', SALT)}'`]);
    expect(build(op).warnings).toEqual([]);
  });

  it('hashes with the server’s scram_iterations, never fewer than 4096 (review of #227)', () => {
    const op: SecurityOperation = { kind: 'setPassword', name: 'app', password: 'pencil' };
    const iterationsOf = (iterations: number | null) =>
      Number(/SCRAM-SHA-256\$(\d+):/.exec(build(op, 180000, iterations).statements[0]?.sql ?? '')?.[1]);
    expect(iterationsOf(10000)).toBe(10000);
    expect(iterationsOf(1000)).toBe(4096);
    expect(iterationsOf(null)).toBe(4096);
    const dialect = postgresDialectFor({
      version: '18.0',
      versionNumber: 180000,
      flavor: null,
      standardStrings: true,
      scramIterations: 8192,
    });
    expect(dialect.security?.(op).statements[0]?.sql).toMatch(/PASSWORD 'SCRAM-SHA-256\$8192:/);
  });

  it('sends a password outside ASCII as text, masked, and says so', () => {
    const op: SecurityOperation = { kind: 'setPassword', name: 'app', password: "pä'ss" };
    expect(sql(op)).toEqual([`ALTER ROLE "app" WITH PASSWORD 'pä''ss'`]);
    expect(display(op)).toEqual([`ALTER ROLE "app" WITH PASSWORD ${PASSWORD_MASK}`]);
    expect(build(op).warnings.join(' ')).toMatch(/as text/);
  });

  it('removes the password for an empty one, and says so', () => {
    const op: SecurityOperation = { kind: 'setPassword', name: 'app', password: '' };
    expect(sql(op)).toEqual(['ALTER ROLE "app" WITH PASSWORD NULL']);
    expect(build(op).warnings.join(' ')).toMatch(/removes/);
  });

  it('never writes the password anywhere, whatever it holds', () => {
    for (const password of ["it's \\ a ' test", 'x'.repeat(1024), 'Tr0ub4dor&3-horse']) {
      const built = build({ kind: 'createPrincipal', principal: { ...role(), password } });
      for (const statement of built.statements) {
        expect(statement.sql).not.toContain(password);
        expect(statement.display).not.toContain(password);
      }
      expect(built.warnings.join(' ')).not.toContain(password);
    }
  });

  it('goes through the dialect, with a random salt each time', () => {
    const dialect = postgresDialectFor({
      version: '18.0',
      versionNumber: 180000,
      flavor: null,
      standardStrings: true,
    });
    const once = dialect.security?.({ kind: 'setPassword', name: 'app', password: 'pencil' });
    const twice = dialect.security?.({ kind: 'setPassword', name: 'app', password: 'pencil' });
    expect(once?.statements[0]?.sql).toMatch(/^ALTER ROLE "app" WITH PASSWORD 'SCRAM-SHA-256\$4096:/);
    expect(once?.statements[0]?.sql).not.toBe(twice?.statements[0]?.sql);
    expect(once?.statements[0]?.display).toBe(twice?.statements[0]?.display);
  });
});

describe('names', () => {
  it('quotes every name, so a hostile one stays one name', () => {
    expect(sql({ kind: 'dropPrincipal', name: 'x"; DROP ROLE postgres; --' })).toEqual([
      'DROP ROLE "x""; DROP ROLE postgres; --"',
    ]);
    for (const statement of sql({ kind: 'grant', grants: [grant({ principal: { name: 'a\'b"c' } })] }))
      expect(splitStatements(statement, 'postgres')).toHaveLength(1);
  });

  it('refuses a name longer than 63 bytes, which the server would truncate', () => {
    refused({ kind: 'dropPrincipal', name: 'é'.repeat(32) });
    expect(sql({ kind: 'dropPrincipal', name: 'é'.repeat(31) })).toHaveLength(1);
    refused({
      kind: 'grant',
      grants: [grant({ object: { kind: 'object', ref: { ...table, name: 'x'.repeat(64) } } })],
    });
  });

  it('ignores a host, and says so', () => {
    expect(build({ kind: 'dropPrincipal', name: 'app', host: '%' }).warnings.join(' ')).toMatch(/host/);
  });
});

describe('grants', () => {
  it('writes one statement per principal, target and grant option', () => {
    expect(
      sql({
        kind: 'grant',
        grants: [grant(), grant({ privilege: 'INSERT' }), grant({ privilege: 'UPDATE', grantable: true })],
      }),
    ).toEqual([
      'GRANT SELECT, INSERT ON TABLE "public"."orders" TO "app"',
      'GRANT UPDATE ON TABLE "public"."orders" TO "app" WITH GRANT OPTION',
    ]);
  });

  it('writes each target in its own words', () => {
    const on = (object: PrivilegeGrant['object'], privilege: string) =>
      sql({ kind: 'grant', grants: [grant({ object, privilege })] })[0];
    expect(on({ kind: 'database', name: 'shop', pattern: null }, 'CONNECT')).toBe(
      'GRANT CONNECT ON DATABASE "shop" TO "app"',
    );
    expect(on({ kind: 'schema', name: 'public', pattern: null }, 'USAGE')).toBe(
      'GRANT USAGE ON SCHEMA "public" TO "app"',
    );
    expect(on({ kind: 'object', ref: { ...table, name: 'orders_id_seq', kind: 'sequence' } }, 'USAGE')).toBe(
      'GRANT USAGE ON SEQUENCE "public"."orders_id_seq" TO "app"',
    );
    expect(on({ kind: 'object', ref: { ...table, name: 'v', kind: 'view' } }, 'SELECT')).toBe(
      'GRANT SELECT ON TABLE "public"."v" TO "app"',
    );
  });

  it('grants on every table or every sequence of a schema, to PUBLIC too', () => {
    const everything = { kind: 'schema' as const, name: 'public', pattern: '*' };
    expect(
      sql({
        kind: 'grant',
        grants: [
          grant({ object: everything, principal: { name: 'public' } }),
          grant({ object: everything, privilege: 'USAGE', principal: { name: 'public' } }),
        ],
      }),
    ).toEqual([
      'GRANT SELECT ON ALL TABLES IN SCHEMA "public" TO PUBLIC',
      'GRANT USAGE ON ALL SEQUENCES IN SCHEMA "public" TO PUBLIC',
    ]);
  });

  it('revokes the grant option alone for a grantable grant', () => {
    expect(sql({ kind: 'revoke', grants: [grant({ grantable: true })] })).toEqual([
      'REVOKE GRANT OPTION FOR SELECT ON TABLE "public"."orders" FROM "app"',
    ]);
    expect(sql({ kind: 'revoke', grants: [grant()] })).toEqual([
      'REVOKE SELECT ON TABLE "public"."orders" FROM "app"',
    ]);
  });

  it('writes only the privileges the version lists for the target', () => {
    refused({ kind: 'grant', grants: [grant({ privilege: 'MAINTAIN' })] }, PG16);
    expect(sql({ kind: 'grant', grants: [grant({ privilege: 'MAINTAIN' })] }, 170000)).toHaveLength(1);
    refused({
      kind: 'grant',
      grants: [grant({ object: { kind: 'schema', name: 'public', pattern: null } })],
    });
    refused({ kind: 'grant', grants: [grant({ privilege: 'SELECT; DROP' })] });
  });

  it('refuses what Postgres can’t grant on', () => {
    refused({ kind: 'grant', grants: [grant({ object: { kind: 'global', name: null, pattern: null } })] });
    refused({
      kind: 'grant',
      grants: [grant({ object: { kind: 'database', name: null, pattern: 'shop%' } })],
    });
    refused({
      kind: 'grant',
      grants: [grant({ object: { kind: 'schema', name: 'public', pattern: 'x.*' } })],
    });
    refused({
      kind: 'grant',
      grants: [
        grant({
          privilege: 'EXECUTE',
          object: { kind: 'object', ref: { ...table, kind: 'function', signature: 'int' } },
        }),
      ],
    });
    refused({ kind: 'grant', grants: [grant({ principal: { name: 'public' }, grantable: true })] });
  });
});

describe('membership', () => {
  const member = { role: { name: 'readers' }, member: { name: 'app' } };

  it('grants a role with ADMIN OPTION before 16, and every option from 16', () => {
    expect(sql({ kind: 'grantRole', ...member, admin: true }, 140000)).toEqual([
      'GRANT "readers" TO "app" WITH ADMIN OPTION',
    ]);
    expect(sql({ kind: 'grantRole', ...member }, 140000)).toEqual(['GRANT "readers" TO "app"']);
    expect(sql({ kind: 'grantRole', ...member, admin: true, inherit: false, set: true }, PG16)).toEqual([
      'GRANT "readers" TO "app" WITH ADMIN TRUE, INHERIT FALSE, SET TRUE',
    ]);
    refused({ kind: 'grantRole', ...member, inherit: false }, 150000);
  });

  it('revokes a membership, or one option of it alone', () => {
    expect(sql({ kind: 'revokeRole', ...member })).toEqual(['REVOKE "readers" FROM "app"']);
    expect(sql({ kind: 'revokeRole', ...member, admin: true }, 140000)).toEqual([
      'REVOKE ADMIN OPTION FOR "readers" FROM "app"',
    ]);
    expect(sql({ kind: 'revokeRole', ...member, inherit: true, set: true }, PG16)).toEqual([
      'REVOKE INHERIT OPTION FOR "readers" FROM "app"',
      'REVOKE SET OPTION FOR "readers" FROM "app"',
    ]);
  });
});

describe('alter and drop', () => {
  it('writes only what changes, and renames apart', () => {
    expect(sql({ kind: 'alterPrincipal', name: 'app', patch: { canLogin: false } })).toEqual([
      'ALTER ROLE "app" WITH NOLOGIN',
    ]);
    const renamed = build({
      kind: 'alterPrincipal',
      name: 'app',
      patch: { name: 'app2', attributes: { inherit: false } },
    });
    expect(renamed.statements.map((statement) => statement.sql)).toEqual([
      'ALTER ROLE "app" RENAME TO "app2"',
      'ALTER ROLE "app2" WITH NOINHERIT',
    ]);
    expect(renamed.warnings.join(' ')).toMatch(/MD5/);
    expect(
      sql({
        kind: 'alterPrincipal',
        name: 'app',
        patch: { attributes: { validUntil: null, connectionLimit: -1 } },
      }),
    ).toEqual([`ALTER ROLE "app" WITH CONNECTION LIMIT -1 VALID UNTIL 'infinity'`]);
    const nothing = build({ kind: 'alterPrincipal', name: 'app', patch: {} });
    expect(nothing.statements).toEqual([]);
    expect(nothing.warnings).toEqual(['Nothing to change.']);
  });

  it('refuses attribute values it can’t write, and skips ones it doesn’t know', () => {
    refused({ kind: 'alterPrincipal', name: 'app', patch: { attributes: { superuser: 'yes' } } });
    refused({ kind: 'alterPrincipal', name: 'app', patch: { attributes: { connectionLimit: 1.5 } } });
    refused({ kind: 'alterPrincipal', name: 'app', patch: { attributes: { connectionLimit: -2 } } });
    // Postgres stores the limit as an int4 (review of #227).
    refused({ kind: 'alterPrincipal', name: 'app', patch: { attributes: { connectionLimit: 2 ** 31 } } });
    expect(
      sql({ kind: 'alterPrincipal', name: 'app', patch: { attributes: { connectionLimit: 2 ** 31 - 1 } } }),
    ).toEqual(['ALTER ROLE "app" WITH CONNECTION LIMIT 2147483647']);
    refused({ kind: 'alterPrincipal', name: 'app', patch: { attributes: { validUntil: "2027'; DROP" } } });
    const unknown = build({ kind: 'alterPrincipal', name: 'app', patch: { attributes: { builtIn: true } } });
    expect(unknown.statements).toEqual([]);
    expect(unknown.warnings.join(' ')).toMatch(/builtIn/);
  });

  it('drops after reassigning and dropping what the role owns, and warns about both', () => {
    const dropped = build({ kind: 'dropPrincipal', name: 'app', reassignTo: 'postgres', dropOwned: true });
    expect(dropped.statements.map((statement) => statement.sql)).toEqual([
      'REASSIGN OWNED BY "app" TO "postgres"',
      'DROP OWNED BY "app"',
      'DROP ROLE "app"',
    ]);
    expect(dropped.warnings.join(' ')).toMatch(/current database/);
    expect(dropped.warnings.join(' ')).toMatch(/drops the objects/);
  });
});

describe('settings', () => {
  it('sets and resets a setting, the parameter quoted part by part', () => {
    expect(
      sql({ kind: 'setConfig', name: 'app', parameter: 'pg_stat_statements.track', value: 'all' }),
    ).toEqual([`ALTER ROLE "app" SET "pg_stat_statements"."track" = 'all'`]);
    expect(sql({ kind: 'setConfig', name: 'app', parameter: 'work_mem', value: null })).toEqual([
      'ALTER ROLE "app" RESET "work_mem"',
    ]);
  });

  it('writes a list setting as its elements, as the server lists it back', () => {
    expect(
      sql({ kind: 'setConfig', name: 'app', parameter: 'search_path', value: 'app, "$user", "Odd, name"' }),
    ).toEqual([`ALTER ROLE "app" SET "search_path" = 'app', '$user', 'Odd, name'`]);
  });
});

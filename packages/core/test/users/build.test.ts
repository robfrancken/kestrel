import type { DriverCapabilities, PrivilegeGrant, SecurityOperation } from '@suite/contracts';
import { createFakeDialect, createFakeDriver, type Dialect } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { buildSecurity, SECURITY_STATEMENTS_MAX } from '#core/users/build';
import { operationRisk, securitySummaries } from '#core/users/classify';
import { targetDatabase } from '#core/users/database';

// Building and classifying a batch (WP 5.11 plan §2.4 and §2.5, Task 4.2): the dialect's statements numbered with
// their operation, display text checked to hold no password, each operation's risk set by the core on top of the
// classifier's, and the one database a batch runs in.

const security = createFakeDriver().descriptor.info.capabilities.security;
const dialect = createFakeDialect();
const grant = (patch: Partial<PrivilegeGrant> = {}): PrivilegeGrant => ({
  principal: { name: 'app' },
  privilege: 'SELECT',
  grantable: false,
  grantor: null,
  object: {
    kind: 'object',
    ref: { connectionId: 'conn-1', database: null, schema: 'public', name: 'orders', kind: 'table' },
  },
  ...patch,
});
const create: SecurityOperation = {
  kind: 'createPrincipal',
  principal: { name: 'app', kind: 'user', canLogin: true, attributes: {}, password: 'Tr0ub4dor&3' },
};

describe('buildSecurity', () => {
  it('numbers each statement with its operation, and keeps each warning once', () => {
    const built = buildSecurity(dialect, [
      create,
      { kind: 'dropPrincipal', name: 'old', reassignTo: 'postgres', dropOwned: true },
      { kind: 'alterPrincipal', name: 'a', patch: {} },
      { kind: 'alterPrincipal', name: 'b', patch: {} },
    ]);
    expect(built.statements.map((statement) => statement.operation)).toEqual([0, 1, 1, 1]);
    expect(built.warnings).toEqual(['Nothing to change.']);
  });

  it('refuses a batch of more than SECURITY_STATEMENTS_MAX statements', () => {
    const many = Array.from({ length: SECURITY_STATEMENTS_MAX + 1 }, (_, i) =>
      grant({ object: { kind: 'object', ref: { ...grantRef(), name: `t${i}` } } }),
    );
    expect(() =>
      buildSecurity(dialect, [{ kind: 'grant', grants: many.slice(0, 1000) }, ...rest(many)]),
    ).toThrow(expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'tooManyStatements' } }));
  });

  it('refuses a driver whose display text shows a password: a driver bug', () => {
    const leaky: Dialect = {
      ...dialect,
      security: () => ({ statements: [{ sql: 'x', display: "PASSWORD 'Tr0ub4dor&3'" }], warnings: [] }),
    };
    expect(() => buildSecurity(leaky, [create])).toThrow(expect.objectContaining({ code: 'INTERNAL' }));
    const chatty: Dialect = {
      ...dialect,
      security: () => ({ statements: [], warnings: ['Tr0ub4dor&3 is weak'] }),
    };
    expect(() => buildSecurity(chatty, [create])).toThrow(expect.objectContaining({ code: 'INTERNAL' }));
  });

  it('also refuses a password’s literal forms and anything shaped like a verifier (review of #232)', () => {
    const quoted: SecurityOperation = { kind: 'setPassword', name: 'app', password: "it's-secret" };
    const showing = (display: string): Dialect => ({
      ...dialect,
      security: () => ({ statements: [{ sql: 'x', display }], warnings: [] }),
    });
    for (const display of [
      "PASSWORD 'it''s-secret'",
      "PASSWORD 'it\\'s-secret'",
      "PASSWORD 'SCRAM-SHA-256$4096:c2FsdA==$a2V5:a2V5'",
      "IDENTIFIED BY PASSWORD '*0123456789ABCDEF0123456789ABCDEF01234567'",
    ])
      expect(() => buildSecurity(showing(display), [quoted]), display).toThrow(
        expect.objectContaining({ code: 'INTERNAL' }),
      );
    expect(buildSecurity(showing('PASSWORD <password>'), [quoted]).statements).toHaveLength(1);
  });
});

function grantRef() {
  return { connectionId: 'conn-1', database: null, schema: 'public', name: 'orders', kind: 'table' as const };
}

/** The rest of `grants` as grant operations of at most 1000 each. */
function rest(grants: PrivilegeGrant[]): SecurityOperation[] {
  const ops: SecurityOperation[] = [];
  for (let at = 1000; at < grants.length; at += 1000)
    ops.push({ kind: 'grant', grants: grants.slice(at, at + 1000) });
  return ops;
}

type Patch = Extract<SecurityOperation, { kind: 'alterPrincipal' }>['patch'];

describe('operationRisk (§2.5)', () => {
  const risk = (op: SecurityOperation) => operationRisk(op, security);
  const write = { destructive: false, reasons: [] };
  const losesAccess = { destructive: true, reasons: ['revokesAccess'] };

  it('makes creating, granting and settings writes', () => {
    expect(risk(create)).toEqual(write);
    expect(risk({ kind: 'grant', grants: [grant()] })).toEqual(write);
    expect(risk({ kind: 'grantRole', role: { name: 'r' }, member: { name: 'app' } })).toEqual(write);
    expect(risk({ kind: 'setConfig', name: 'app', parameter: 'work_mem', value: '64MB' })).toEqual(write);
  });

  it('makes an alter that only widens a write', () => {
    const widening: Patch[] = [
      { canLogin: true },
      { attributes: { createdb: true } },
      { attributes: { connectionLimit: -1 } },
      { attributes: { inherit: true } },
    ];
    for (const patch of widening)
      expect(risk({ kind: 'alterPrincipal', name: 'app', patch }), JSON.stringify(patch)).toEqual(write);
  });

  it('makes an alter that narrows or renames destructive', () => {
    const narrowing: Patch[] = [
      { canLogin: false },
      { attributes: { superuser: false } },
      { attributes: { connectionLimit: 5 } },
      { attributes: { somethingNew: true } },
      { name: 'renamed' },
    ];
    for (const patch of narrowing)
      expect(risk({ kind: 'alterPrincipal', name: 'app', patch }), JSON.stringify(patch)).toEqual(
        losesAccess,
      );
    expect(risk({ kind: 'alterPrincipal', name: 'app', patch: { name: 'app' } })).toEqual(write);
  });

  it('makes a membership grant that takes an option away destructive (review of #232)', () => {
    for (const option of ['admin', 'inherit', 'set'] as const)
      expect(
        risk({ kind: 'grantRole', role: { name: 'r' }, member: { name: 'app' }, [option]: false }),
      ).toEqual(losesAccess);
    expect(risk({ kind: 'grantRole', role: { name: 'r' }, member: { name: 'app' }, admin: true })).toEqual(
      write,
    );
  });

  it('makes a new password, a revoke and a role revoke destructive', () => {
    expect(risk({ kind: 'setPassword', name: 'app', password: 'x' })).toEqual(losesAccess);
    expect(risk({ kind: 'revoke', grants: [grant()] })).toEqual(losesAccess);
    expect(risk({ kind: 'revokeRole', role: { name: 'r' }, member: { name: 'app' } })).toEqual(losesAccess);
  });

  it('makes a drop destructive, and dropping what it owns data loss', () => {
    expect(risk({ kind: 'dropPrincipal', name: 'app' })).toEqual({ destructive: true, reasons: ['drop'] });
    expect(risk({ kind: 'dropPrincipal', name: 'app', dropOwned: true })).toEqual({
      destructive: true,
      reasons: ['drop', 'dataLoss'],
    });
  });
});

describe('securitySummaries', () => {
  it('summarizes the display text, raising the classifier’s answer and never lowering it', () => {
    const ops: SecurityOperation[] = [
      create,
      { kind: 'revoke', grants: [grant()] },
      { kind: 'setConfig', name: 'app', parameter: 'default_transaction_read_only', value: 'off' },
    ];
    // A dialect whose setting reads as the classifier knows it: SET … = off turns off read-only.
    const plain: Dialect = {
      ...dialect,
      security: (op) =>
        op.kind === 'setConfig'
          ? { statements: [{ sql: 'x', display: 'SET default_transaction_read_only = off' }], warnings: [] }
          : (dialect.security?.(op) ?? { statements: [], warnings: [] }),
    };
    const built = buildSecurity(plain, ops);
    const summaries = securitySummaries(built.statements, ops, 'postgres', security);
    expect(summaries.map((summary) => summary.sql)).toEqual(
      built.statements.map((statement) => statement.display),
    );
    expect(summaries.map((summary) => summary.index)).toEqual([0, 1, 2]);
    expect(summaries[0]?.classification).toMatchObject({ kind: 'ddl', destructive: false });
    expect(summaries[1]?.classification).toMatchObject({ destructive: true, reasons: ['revokesAccess'] });
    expect(summaries[2]?.classification.reasons).toContain('disablesReadOnly');
    expect(summaries[2]?.classification.destructive).toBe(true);
  });
});

describe('targetDatabase', () => {
  const capabilities = (databaseSwitchInSession: boolean) =>
    ({ databaseSwitchInSession }) as Pick<
      DriverCapabilities,
      'databaseSwitchInSession'
    > as DriverCapabilities;
  const runtime = (databaseSwitchInSession: boolean) => ({
    capabilities: capabilities(databaseSwitchInSession),
    defaultDatabase: () => 'postgres',
  });
  const inDatabase = (database: string | null) =>
    grant({ object: { kind: 'object', ref: { ...grantRef(), database } } });

  it('runs a batch in the one database its object and schema grants name', () => {
    const ops: SecurityOperation[] = [
      { kind: 'grant', grants: [inDatabase('analytics')] },
      {
        kind: 'grant',
        grants: [grant({ object: { kind: 'schema', name: 'public', pattern: null, database: 'analytics' } })],
      },
      create,
    ];
    expect(targetDatabase(ops, runtime(false))).toBe('analytics');
    expect(targetDatabase([create], runtime(false))).toBe('postgres');
    expect(targetDatabase([{ kind: 'grant', grants: [inDatabase(null)] }], runtime(false))).toBe('postgres');
  });

  it('refuses grants in two databases where a session holds one, and allows them where it switches', () => {
    const ops: SecurityOperation[] = [
      { kind: 'grant', grants: [inDatabase('analytics'), inDatabase('shop')] },
    ];
    expect(() => targetDatabase(ops, runtime(false))).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'oneDatabase' } }),
    );
    expect(targetDatabase(ops, runtime(true))).toBe('postgres');
  });
});

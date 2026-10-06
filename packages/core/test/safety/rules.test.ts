import type {
  Classification,
  SafeModeLevel,
  SafetyOrigin,
  SafetyReason,
  StatementKind,
  StatementSummary,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { decide, requiresTypedName } from '../../src/runtime/safety/rules';

// The gate's rules (spec 01 §4.5, acceptance criterion 2): level × origin × statement kind.

const LEVELS: SafeModeLevel[] = ['off', 'confirmDestructive', 'confirmWrites', 'confirmAll', 'readOnly'];
const ORIGINS: SafetyOrigin[] = ['editor', 'grid', 'structure', 'import', 'sqlFile', 'restore', 'app'];

function statement(
  kind: StatementKind,
  reasons: SafetyReason[] = [],
  sql = `-- a ${kind} statement`,
): StatementSummary {
  const classification: Classification = {
    kind,
    destructive: reasons.some((r) => r !== 'unknownStatement'),
    reasons,
    returnsRows: kind === 'read',
  };
  return { index: 0, sql, start: 0, end: sql.length, classification };
}

const read = statement('read');
const write = statement('write');
const MIXES: Record<string, StatementSummary[]> = {
  read: [read],
  write: [write],
  ddl: [statement('ddl')],
  transaction: [statement('transaction')],
  session: [statement('session')],
  unknown: [statement('unknown', ['unknownStatement'])],
  destructiveWrite: [statement('write', ['missingWhere', 'deleteAll'])],
  destructiveDdl: [statement('ddl', ['drop'])],
  disablesReadOnly: [statement('session', ['disablesReadOnly'])],
  readThenDrop: [read, statement('ddl', ['drop'])],
  modifyingCte: [statement('write', [], 'WITH g AS (DELETE FROM t RETURNING *) SELECT * FROM g')],
};

const isRead = (mix: string): boolean => mix === 'read';
const isDestructive = (mix: string): boolean =>
  ['destructiveWrite', 'destructiveDdl', 'disablesReadOnly', 'readThenDrop', 'modifyingCte'].includes(mix);
const confirmAllOrigin = (origin: SafetyOrigin): boolean => origin === 'editor' || origin === 'sqlFile';

/** What spec 01 §4.5 says each combination does. */
function expected(level: SafeModeLevel, origin: SafetyOrigin, mix: string): 'allow' | 'confirm' | 'reject' {
  if (origin === 'app') return isRead(mix) ? 'allow' : 'reject';
  switch (level) {
    case 'off':
      return 'allow';
    case 'readOnly':
      return isRead(mix) ? 'allow' : 'reject';
    case 'confirmDestructive':
      return isDestructive(mix) ? 'confirm' : 'allow';
    case 'confirmWrites':
      return isRead(mix) ? 'allow' : 'confirm';
    case 'confirmAll':
      return confirmAllOrigin(origin) || !isRead(mix) ? 'confirm' : 'allow';
  }
}

function outcome(level: SafeModeLevel, origin: SafetyOrigin, statements: StatementSummary[]) {
  const decision = decide({ level, origin, statements });
  if (typeof decision === 'string') return decision;
  expect(decision.reject.code).toBe('READ_ONLY_VIOLATION');
  return 'reject';
}

describe('decide', () => {
  for (const level of LEVELS)
    for (const origin of ORIGINS)
      it(`${level} × ${origin}`, () => {
        const got = Object.fromEntries(
          Object.entries(MIXES).map(([mix, s]) => [mix, outcome(level, origin, s)]),
        );
        const want = Object.fromEntries(Object.keys(MIXES).map((mix) => [mix, expected(level, origin, mix)]));
        expect(got).toEqual(want);
      });

  it('never confirms for origin app, at any level', () => {
    for (const level of LEVELS)
      for (const statements of Object.values(MIXES))
        expect(outcome(level, 'app', statements)).not.toBe('confirm');
  });

  it('rejects a read classified as turning read-only off at level readOnly', () => {
    const sneaky = statement('read', ['disablesReadOnly']);
    expect(outcome('readOnly', 'editor', [sneaky])).toBe('reject');
  });

  it('allows an empty statement list', () => {
    for (const level of LEVELS) expect(decide({ level, origin: 'editor', statements: [] })).toBe('allow');
  });

  it('explains a read-only violation', () => {
    const decision = decide({ level: 'readOnly', origin: 'editor', statements: [write] });
    if (typeof decision === 'string') throw new Error(`expected a rejection, got ${decision}`);
    expect(decision.reject).toMatchObject({ code: 'READ_ONLY_VIOLATION', retryable: false });
    expect(decision.reject.hint).toBeTruthy();
  });
});

describe('requiresTypedName', () => {
  const destructive = [statement('ddl', ['drop'])];
  it('is true only for production, a destructive statement and the setting on', () => {
    expect(requiresTypedName('production', destructive, true)).toBe(true);
    expect(requiresTypedName('production', destructive, false)).toBe(false);
    expect(requiresTypedName('production', [write], true)).toBe(false);
    for (const env of ['local', 'development', 'testing', 'staging'] as const)
      expect(requiresTypedName(env, destructive, true)).toBe(false);
  });
});

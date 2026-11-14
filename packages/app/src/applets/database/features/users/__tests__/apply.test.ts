import { type SuiteError, type SuiteErrorCode } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { refusalOf } from '../composables/apply';

// The refusals the core names (WP 5.11 plan §2.6), said in words; any other error shows as itself.

const failure = (code: SuiteErrorCode, data?: Record<string, unknown>): SuiteError => ({
  code,
  message: 'refused',
  retryable: false,
  ...(data ? { data } : {}),
});

describe('refusalOf', () => {
  it('names the missing privilege', () => {
    expect(
      refusalOf(failure('QUERY_ERROR', { reason: 'missingPrivilege', privilege: 'CREATEROLE' })),
    ).toEqual({ key: 'users.refusal.missingPrivilege', params: { privilege: 'CREATEROLE' } });
  });

  it('maps each named refusal and a read-only connection', () => {
    for (const reason of ['ownAccount', 'oneDatabase', 'tooManyStatements', 'inProgress', 'hasDependents'])
      expect(refusalOf(failure('INVALID_INPUT', { reason }))?.key).toBe(`users.refusal.${reason}`);
    expect(refusalOf(failure('READ_ONLY_VIOLATION'))?.key).toBe('users.refusal.readOnly');
  });

  it('leaves any other error to show as itself', () => {
    expect(refusalOf(failure('QUERY_ERROR', { reason: 'somethingElse' }))).toBeNull();
  });
});

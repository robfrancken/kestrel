import { describe, expect, it } from 'vitest';

import { gate } from '../gate';
import type { ContextKeys } from '../types';

// UI clarity audit 2, item 33 (follow-up): a command's `when` and its reason come from one list of checks, so the
// palette never gives a reason for a command it can run, and always gives the one for the check that failed.

const ctx = {} as ContextKeys;

describe('gate', () => {
  it('passes with no reason only while every check passes', () => {
    for (const first of [true, false])
      for (const second of [true, false]) {
        const { when, whyNot } = gate([() => first, 'first.fails'], [() => second, 'second.fails']);
        expect(when(ctx)).toBe(first && second);
        expect(whyNot(ctx) === null).toBe(when(ctx));
      }
  });

  it('names the first check that fails, and stops there', () => {
    let later = 0;
    const { when, whyNot } = gate(
      [() => true, 'first.fails'],
      [() => false, 'second.fails'],
      [
        () => {
          later += 1;
          return false;
        },
        'third.fails',
      ],
    );
    expect(whyNot(ctx)).toBe('second.fails');
    expect(when(ctx)).toBe(false);
    expect(later).toBe(0);
  });

  it("gives a failing check's params with its key, and a bare key without them", () => {
    const { whyNot } = gate(
      [(c) => c['tab.id'] !== null, 'no.tab'],
      [() => false, 'use.other', { command: 'other.title' }],
    );
    expect(whyNot({ 'tab.id': null } as ContextKeys)).toBe('no.tab');
    expect(whyNot({ 'tab.id': 't1' } as ContextKeys)).toEqual({
      key: 'use.other',
      params: { command: 'other.title' },
    });
  });

  it('hands each check the context', () => {
    const { whyNot } = gate([(c) => c['tab.id'] !== null, 'no.tab']);
    expect(whyNot({ 'tab.id': null } as ContextKeys)).toBe('no.tab');
    expect(whyNot({ 'tab.id': 't1' } as ContextKeys)).toBeNull();
  });
});

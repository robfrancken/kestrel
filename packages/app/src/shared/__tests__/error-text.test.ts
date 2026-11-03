import { SUITE_ERROR_CODES, type SuiteError } from '@suite/contracts';
import { describe, expect, it } from 'vitest';
import { createI18n } from 'vue-i18n';

import en from '#app/shell/locales/en.json';
import { formatDateTime } from '../dates';
import { errorText, nextStep } from '../error-text';

const { global } = createI18n({ legacy: false, locale: 'en', messages: { en } });
const i18n = { t: (key: string, values?: Record<string, unknown>) => global.t(key, values ?? {}) };
const next = en.shell.error.next as Record<string, string>;

const error = (code: string, extras: Partial<SuiteError> = {}): SuiteError =>
  ({ code, message: 'Something failed.', retryable: false, ...extras }) as SuiteError;

// UI clarity audit, third pass: every error says what happened (the core's message) and what to do next.
describe('nextStep', () => {
  it('words a next step for every error code', () => {
    for (const code of SUITE_ERROR_CODES) expect(next[code], code).toMatch(/\S/);
  });

  it('keeps the core’s own hint, which knows more than the code', () => {
    expect(nextStep(error('CONNECTION_REFUSED', { hint: 'Start Docker.' }), i18n)).toBe('Start Docker.');
  });

  it('answers with the step for the code when the core gave no hint', () => {
    expect(nextStep(error('CONNECTION_REFUSED'), i18n)).toBe(next['CONNECTION_REFUSED']);
  });

  it('adds nothing to a refusal the core classified, whose message says it precisely', () => {
    expect(nextStep(error('INVALID_INPUT', { data: { reason: 'toolMissing' } }), i18n)).toBeNull();
    expect(errorText(error('INVALID_INPUT', { data: { reason: 'toolMissing' } }), i18n)).toBe('Something failed.');
  });

  it('falls back to the generic step for a code it doesn’t know', () => {
    expect(nextStep(error('SOMETHING_NEW'), i18n)).toBe(next['unknown']);
    expect(nextStep(error('toString'), i18n)).toBe(next['unknown']);
  });

  it('names the host an account is missing for, and stays generic without one', () => {
    expect(nextStep(error('ACCOUNT_REQUIRED', { data: { host: 'github.com' } }), i18n)).toBe(
      'Sign in to an account on github.com, then try again.',
    );
    expect(nextStep(error('ACCOUNT_REQUIRED'), i18n)).toBe(next['ACCOUNT_REQUIRED']);
    expect(nextStep(error('ACCOUNT_REQUIRED', { data: { host: 42 } }), i18n)).toBe(next['ACCOUNT_REQUIRED']);
  });

  it('says when a rate limit resets, and stays generic without a valid time', () => {
    const resetAt = '2026-11-03T10:15:00.000Z';
    expect(nextStep(error('RATE_LIMITED', { data: { resetAt } }), i18n)).toBe(
      `The host limits how many requests it takes. Try again after ${formatDateTime(resetAt)}.`,
    );
    expect(nextStep(error('RATE_LIMITED', { data: { resetAt: 'soon' } }), i18n)).toBe(next['RATE_LIMITED']);
  });
});

describe('errorText', () => {
  it('puts what happened before what to do, for a toast', () => {
    expect(errorText(error('CONNECTION_LOST'), i18n)).toBe(`Something failed. ${next['CONNECTION_LOST']}`);
    expect(errorText(error('QUERY_ERROR', { hint: 'Check the name.' }), i18n)).toBe(
      'Something failed. Check the name.',
    );
  });

  it('keeps the message alone for an Error that isn’t a SuiteError', () => {
    expect(errorText(new Error('disk full'), i18n)).toBe('disk full');
  });
});


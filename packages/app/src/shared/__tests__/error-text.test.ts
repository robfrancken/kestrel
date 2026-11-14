import { SUITE_ERROR_CODES, TOOL_IDS, type SuiteError } from '@suite/contracts';
import { describe, expect, it } from 'vitest';
import { createI18n } from 'vue-i18n';

import en from '#app/shell/locales/en.json';
import { formatDateTime } from '../dates';
import { errorText, nextStep, toolSettingsSection } from '../error-text';

const { global } = createI18n({ legacy: false, locale: 'en', messages: { en } });
const i18n = { t: (key: string, values?: Record<string, unknown>) => global.t(key, values ?? {}) };
const next = en.shell.error.next as Record<string, string>;
const tools = en.shell.error.tools as Record<string, string>;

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
    expect(errorText(error('INVALID_INPUT', { data: { reason: 'toolMissing' } }), i18n)).toBe(
      'Something failed.',
    );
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

// 02 §5.az: the core's error details, named in the step (renderer PR for the backlog from #555).
describe('nextStep, with the core’s details', () => {
  it('names the host and port it couldn’t reach, and stays generic without both', () => {
    const at = { host: 'db.internal', port: 5432 };
    expect(nextStep(error('CONNECTION_REFUSED', { data: at }), i18n)).toBe(
      'Check that db.internal:5432 is reachable and that the server is running there, then try again.',
    );
    expect(nextStep(error('CONNECTION_TIMEOUT', { data: at }), i18n)).toBe(
      'Check that db.internal:5432 is reachable from this computer (a VPN or firewall can block it), then try again.',
    );
    expect(nextStep(error('SSH_CONNECT_FAILED', { data: { hop: 0, host: 'bastion', port: 22 } }), i18n)).toBe(
      'Check that bastion:22 is reachable and accepts SSH connections, then try again.',
    );
    expect(nextStep(error('CONNECTION_REFUSED', { data: { host: '::1', port: 5432 } }), i18n)).toContain(
      '[::1]:5432',
    );
    for (const data of [
      { host: 'db.internal' },
      { port: 5432 },
      { host: 'user@db', port: 5432 },
      { host: 'db', port: 0 },
    ])
      expect(nextStep(error('CONNECTION_REFUSED', { data }), i18n), JSON.stringify(data)).toBe(
        next['CONNECTION_REFUSED'],
      );
  });

  it('names a missing tool by its name, and stays generic for one it doesn’t know', () => {
    for (const id of TOOL_IDS) expect(tools[id], id).toMatch(/\S/);
    expect(nextStep(error('TOOL_NOT_FOUND', { data: { tool: 'node' } }), i18n)).toBe(
      'Install Node.js, or put it on your PATH, then try again.',
    );
    expect(nextStep(error('TOOL_NOT_FOUND', { data: { tool: '/usr/bin/evil' } }), i18n)).toBe(
      next['TOOL_NOT_FOUND'],
    );
  });

  it('names the projects and connections that still use a Server, each once', () => {
    const use = (projectName: string, environmentKey: string) => ({
      kind: 'projectLink',
      projectId: `p-${projectName}`,
      projectName,
      environmentKey,
    });
    const uses = [
      use('Shop', 'production'),
      use('Shop', 'staging'),
      use('Blog', 'production'),
      { kind: 'connection', connectionId: 'c1', connectionName: 'Orders' },
    ];
    expect(nextStep(error('SERVER_IN_USE', { data: { uses } }), i18n)).toBe(
      'Unlink it from these projects and connections, then try again: Shop, Blog, Orders.',
    );
    expect(nextStep(error('SERVER_IN_USE', { data: { uses: [] } }), i18n)).toBe(next['SERVER_IN_USE']);
    expect(nextStep(error('SERVER_IN_USE', { data: { uses: 'Shop' } }), i18n)).toBe(next['SERVER_IN_USE']);
  });
});

describe('toolSettingsSection', () => {
  it('is the Settings section that sets a missing transfer tool’s path, else null', () => {
    const missing = (tool: unknown) => error('TOOL_NOT_FOUND', { data: { tool } });
    expect(toolSettingsSection(missing('mysqldump'))).toBe('transfer');
    for (const tool of ['git', 'php', 'aws', '/usr/bin/pg_dump'])
      expect(toolSettingsSection(missing(tool)), tool).toBeNull();
    expect(toolSettingsSection(error('IO_ERROR', { data: { tool: 'pg_dump' } }))).toBeNull();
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

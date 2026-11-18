import { suiteError, type TestResult } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { useConnectionsUiStore } from '../stores/ui';
import {
  byTestId,
  click,
  CONNECTION_IDS,
  mountConnections,
  overrideCore,
  settle,
  type,
  waitFor,
  watchRequests,
  type TestApp,
} from './helpers';

// WP 1.11 scope item 3: "Test" runs connections.test with the current draft and shows each step, with hints.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const input = (id: string): HTMLInputElement => {
  const el = byTestId(id);
  if (!el) throw new Error(`No ${id}`);
  return el as HTMLInputElement;
};

const steps = (): string[] =>
  [...document.querySelectorAll<HTMLElement>('[data-testid^="connections.test.step."]')].map(
    (el) => el.textContent?.replace(/\s+/g, ' ').trim() ?? '',
  );

async function editProdEu(): Promise<void> {
  useConnectionsUiStore().openForm({ connectionId: CONNECTION_IDS.prodEu });
  await waitFor('connections.form.body');
}

const failingAt = (
  code: 'SSH_HOST_KEY_MISMATCH' | 'AUTH_FAILED' | 'TLS_ERROR' | 'CONNECTION_REFUSED',
): TestResult => ({
  ok: false,
  serverVersion: null,
  steps: [
    { step: 'tcp', status: 'ok', durationMs: 3 },
    {
      step: code === 'SSH_HOST_KEY_MISMATCH' ? 'sshHop' : code === 'TLS_ERROR' ? 'tls' : 'auth',
      ...(code === 'SSH_HOST_KEY_MISMATCH' ? { hop: 0 } : {}),
      status: 'error',
      durationMs: 1200,
      message: 'it failed',
      error: suiteError(code, 'it failed'),
    },
  ],
});

describe('testing a connection', () => {
  it('sends the current draft with typed secrets and shows every step', async () => {
    app = await mountConnections();
    const requests = watchRequests(app);
    await editProdEu();
    await type(input('connections.form.secret.dbPassword'), 'typed-pw');
    await click('connections.form.test');
    await waitFor('connections.test.result');
    await settle(50);
    const params = requests.find((r) => r.method === 'connections.test')?.params as {
      draft: { host: string; secrets?: unknown; id?: string };
    };
    expect(params.draft.host).toBe('db-eu-private.internal');
    expect(params.draft.secrets).toEqual({ dbPassword: 'typed-pw' });
    expect(steps()).toEqual([
      expect.stringContaining('SSH hop 1'),
      expect.stringContaining('SSH hop 2'),
      expect.stringContaining('TCP'),
      expect.stringContaining('TLS'),
      expect.stringContaining('Authentication'),
      expect.stringContaining('Ready'),
    ]);
    expect(steps()[0]).toContain('20 ms');
    expect(byTestId('connections.test.result')?.textContent).toContain('PostgreSQL');
  });

  // Hunt 5, F14: a database in a file has no Host, URL, password, TLS or sign-in.
  it('speaks of the file for SQLite: no Host, password note, TLS or Authentication; a URL still fills it', async () => {
    app = await mountConnections();
    useConnectionsUiStore().openForm({ connectionId: CONNECTION_IDS.localSqlite });
    await waitFor('connections.form.body');
    expect(byTestId('connections.form.description')?.textContent).toContain(
      'Choose the file the database is in.',
    );
    expect(byTestId('connections.form.description')?.textContent).not.toContain('Host');
    // A URL is also how the form moves to another engine (CONN-3).
    expect(byTestId('connections.form.importUrl')).not.toBeNull();
    expect(byTestId('connections.form.passwordNote')).toBeNull();
    overrideCore(app, {
      'connections.test': (): TestResult => ({
        ok: true,
        serverVersion: '3.50.4',
        steps: [
          { step: 'tcp', status: 'ok', durationMs: 1 },
          { step: 'tls', status: 'skipped', durationMs: 0 },
          { step: 'auth', status: 'ok', durationMs: 0 },
          { step: 'ready', status: 'ok', durationMs: 1 },
        ],
      }),
    });
    await click('connections.form.test');
    await waitFor('connections.test.result');
    await settle(20);
    expect(steps()).toEqual([expect.stringContaining('Open the file'), expect.stringContaining('Ready')]);
  });

  // Hunt 5, design call 9: the core doesn't open a new file New… named (that would make it): ok, with no steps.
  it('says Save creates a new file the test left alone', async () => {
    app = await mountConnections();
    useConnectionsUiStore().openForm({ connectionId: CONNECTION_IDS.localSqlite });
    await waitFor('connections.form.body');
    overrideCore(app, {
      'connections.test': (): TestResult => ({ ok: true, serverVersion: null, steps: [] }),
    });
    await click('connections.form.test');
    await waitFor('connections.test.result');
    await settle(20);
    expect(byTestId('connections.test.result')?.textContent).toContain(
      "The file doesn't exist yet. Save creates it.",
    );
    expect(steps()).toEqual([]);
  });

  it('shows the failing step with its error', async () => {
    app = await mountConnections();
    await editProdEu();
    await type(input('connections.form.field.host'), 'invalid.example.com');
    await click('connections.form.test');
    await waitFor('connections.test.result');
    await settle(50);
    const tcp = steps().find((s) => s.includes('TCP')) ?? '';
    expect(tcp).toContain('ECONNREFUSED');
    expect(byTestId('connections.test.step.2')?.dataset.status).toBe('error');
  });

  it.each([
    ['SSH_HOST_KEY_MISMATCH', 'known hosts'],
    ['AUTH_FAILED', 'user name and password'],
    ['TLS_ERROR', 'TLS mode'],
  ] as const)('gives a hint for %s', async (code, hint) => {
    app = await mountConnections();
    overrideCore(app, { 'connections.test': () => failingAt(code) });
    await editProdEu();
    await click('connections.form.test');
    await waitFor('connections.test.hint');
    expect(byTestId('connections.test.hint')?.textContent).toContain(hint);
    expect(steps()[1]).toContain('1.2 s');
  });

  // UI clarity audit, third pass: a failure the form has no words of its own for gets the shared next step.
  it('gives the shared next step for any other failure', async () => {
    app = await mountConnections();
    overrideCore(app, { 'connections.test': () => failingAt('CONNECTION_REFUSED') });
    await editProdEu();
    await click('connections.form.test');
    await waitFor('connections.test.hint');
    expect(byTestId('connections.test.hint')?.textContent).toContain('Check the host and port');
  });

  it('links a host-key mismatch to the known-hosts manager', async () => {
    app = await mountConnections();
    overrideCore(app, { 'connections.test': () => failingAt('SSH_HOST_KEY_MISMATCH') });
    await editProdEu();
    await click('connections.form.test');
    await click('connections.test.manageKnownHosts');
    expect(useConnectionsUiStore().knownHosts).toBe(true);
  });
});

// WP 5.19 PR 7 (plan §3.8, §3.9): the cloud tunnel and sign-in token steps, and the form's guidance for a cloud
// tool's failure, by its reason, beside the core's own hint.
describe('testing a connection through the cloud', () => {
  const cloudResult: TestResult = {
    ok: false,
    serverVersion: null,
    steps: [
      { step: 'tunnel', status: 'ok', durationMs: 900, message: 'i-0123456789abcdef0 to db.internal:5432' },
      { step: 'tcp', status: 'ok', durationMs: 3 },
      { step: 'tls', status: 'ok', durationMs: 4 },
      {
        step: 'token',
        status: 'error',
        durationMs: 30,
        error: suiteError('TOOL_FAILED', 'aws failed', {
          hint: 'Run aws sso login --profile staging-admin in a terminal, then try again.',
          data: { phase: 'token', tool: 'aws', reason: 'signInExpired' },
        }),
      },
      { step: 'auth', status: 'skipped', durationMs: 0 },
      { step: 'ready', status: 'skipped', durationMs: 0 },
    ],
  };

  it('labels the tunnel and token steps, and gives the guidance for the failure’s reason', async () => {
    app = await mountConnections();
    overrideCore(app, { 'connections.test': () => cloudResult });
    await editProdEu();
    await click('connections.form.test');
    await waitFor('connections.test.result');
    const step = (n: number): string => byTestId(`connections.test.step.${n}`)?.textContent ?? '';
    expect(step(0)).toContain('Cloud tunnel');
    expect(step(0)).toContain('i-0123456789abcdef0 to db.internal:5432');
    expect(step(3)).toContain('Sign-in token');
    const hint = byTestId('connections.test.hint')?.textContent ?? '';
    expect(hint).toContain('sign-in has expired');
    expect(hint).toContain('aws sso login --profile staging-admin');
  });
});

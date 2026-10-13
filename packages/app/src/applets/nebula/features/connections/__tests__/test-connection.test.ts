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

const failingAt = (code: 'SSH_HOST_KEY_MISMATCH' | 'AUTH_FAILED' | 'TLS_ERROR'): TestResult => ({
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

  it('links a host-key mismatch to the known-hosts manager', async () => {
    app = await mountConnections();
    overrideCore(app, { 'connections.test': () => failingAt('SSH_HOST_KEY_MISMATCH') });
    await editProdEu();
    await click('connections.form.test');
    await click('connections.test.manageKnownHosts');
    expect(useConnectionsUiStore().knownHosts).toBe(true);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEgressGate, memoryLedgerSink } from '@suite/egress';

import { hostEndpoints, useTestGitHub } from '#core/accounts/hosts';
import { createAccountsService } from '#core/accounts/service';
import { createMemoryStore } from '#core/store/memory';
import { harness, signIn, testSecrets, type Harness } from './helpers';

// Review design §3.2 and §3.12: an account's hosts, the rules it registers, and their end.

let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
  useTestGitHub(null);
});

const https = (host: string) => ({ host, port: 443, protocol: 'https' });

describe('egress rules per account host', () => {
  it('names exactly the hosts each kind of host needs', () => {
    expect(hostEndpoints('github.com')).toEqual({
      web: 'https://github.com',
      api: 'https://api.github.com',
      rules: [https('github.com'), https('api.github.com')],
    });
    expect(hostEndpoints('github.acme.internal')).toEqual({
      web: 'https://github.acme.internal',
      api: 'https://github.acme.internal/api/v3',
      rules: [https('github.acme.internal')],
    });
    expect(hostEndpoints('acme.ghe.com')).toEqual({
      web: 'https://acme.ghe.com',
      api: 'https://api.acme.ghe.com',
      rules: [https('acme.ghe.com'), https('api.acme.ghe.com')],
    });
  });

  it('maps only github.com to the fake GitHub in tests, and nothing else', () => {
    useTestGitHub('http://127.0.0.1:4567/');
    expect(hostEndpoints('github.com')).toEqual({
      web: 'http://127.0.0.1:4567',
      api: 'http://127.0.0.1:4567',
      rules: [{ host: '127.0.0.1', port: 4567, protocol: 'https' }],
    });
    expect(hostEndpoints('acme.ghe.com').rules).toEqual([https('acme.ghe.com'), https('api.acme.ghe.com')]);
  });

  it('gives a sign-in in progress one-off rules that end with it, and a saved account standing ones until removed', async () => {
    const harnessed = (h = await harness());
    const allow = vi.spyOn(harnessed.gate, 'allow');
    const allowFor = vi.spyOn(harnessed.gate, 'allowFor');
    const revokeOwner = vi.spyOn(harnessed.gate, 'revokeOwner');
    const id = await signIn(harnessed);
    const rules = hostEndpoints('github.com').rules;
    const flowRules = allow.mock.calls.map(([rule]) => rule);
    expect(flowRules.map(({ host, port, protocol }) => ({ host, port, protocol }))).toEqual(rules);
    expect(flowRules[0]?.purpose).toMatchObject({
      applet: 'core',
      reason: 'signIn',
      source: { kind: 'account' },
    });
    expect(flowRules[0]?.purpose.source).not.toEqual({ kind: 'account', id });
    expect(allowFor).toHaveBeenCalledWith({ kind: 'account', id }, rules, { applet: 'core', reason: 'api' });
    harnessed.service.remove(id);
    expect(revokeOwner).toHaveBeenCalledWith({ kind: 'account', id });
  });

  it("registers saved accounts' rules when the service starts", () => {
    const store = createMemoryStore();
    store.accounts.put({
      id: 'a1',
      kind: 'github',
      host: 'acme.ghe.com',
      login: 'ana',
      name: null,
      auth: 'token',
      clientId: null,
      accessExpiresAt: null,
      refreshExpiresAt: null,
      state: 'ok',
      createdAt: '2026-10-21T10:00:00.000Z',
    });
    const gate = createEgressGate({ sink: memoryLedgerSink() });
    const allowFor = vi.spyOn(gate, 'allowFor');
    const log = () => undefined;
    createAccountsService({
      store,
      gate,
      secrets: testSecrets,
      events: { broadcast: log, toOrigin: log },
      logger: { error: log, warn: log, info: log, debug: log },
    });
    expect(allowFor).toHaveBeenCalledWith(
      { kind: 'account', id: 'a1' },
      hostEndpoints('acme.ghe.com').rules,
      {
        applet: 'core',
        reason: 'api',
      },
    );
    expect(gate.isAllowed({ host: 'api.acme.ghe.com', port: 443, protocol: 'https' })).toBe(true);
    expect(gate.isAllowed({ host: 'github.com', port: 443, protocol: 'https' })).toBe(false);
  });
});

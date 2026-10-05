import type { PromptRequest, PromptResponse } from '@suite/contracts';
import type { OpenSshKnownHost } from '@suite/ssh';
import { describe, expect, it } from 'vitest';

import { createHostKeyVerifier } from '../../src/runtime/host-keys';
import { createPromptManager } from '../../src/runtime/prompts';
import { createMemoryStore } from '../../src/store/memory';
import { fakeSsh, recordingEvents, windowA } from './fakes';

const key = (keyBase64: string) => ({
  host: 'bastion',
  port: 22,
  keyType: 'ssh-ed25519',
  keyBase64,
  fingerprintSha256: `SHA256:${keyBase64}`,
});

function setup(options: { openssh?: OpenSshKnownHost[]; decision?: PromptResponse } = {}) {
  const store = createMemoryStore();
  const events = recordingEvents();
  const prompts = createPromptManager({ events });
  const requests: PromptRequest[] = [];
  events.toOrigin = (origin, event, payload) => {
    if (event !== 'prompt.request') return;
    const request = payload as PromptRequest;
    requests.push(request);
    if (options.decision)
      queueMicrotask(() => prompts.respond(origin, request.promptId, options.decision as PromptResponse));
  };
  const ssh = fakeSsh({ knownHosts: options.openssh ?? [] });
  const verifier = createHostKeyVerifier({ store, ssh, prompts })({
    connectionId: 'conn-1',
    origin: windowA,
  });
  return { store, verifier, requests };
}

const decision = (d: 'acceptOnce' | 'acceptAndSave' | 'reject'): PromptResponse => ({
  kind: 'hostKey',
  decision: d,
});

describe('host-key verifier', () => {
  it('accepts a key in the store silently', async () => {
    const { store, verifier, requests } = setup();
    store.knownHosts.add({
      host: 'bastion',
      port: 22,
      keyType: 'ssh-ed25519',
      fingerprintSha256: 'SHA256:K1',
    });
    await expect(verifier.verify(0, key('K1'))).resolves.toBe('accept');
    expect(requests).toEqual([]);
  });

  it('accepts a key in OpenSSH’s known_hosts silently', async () => {
    const openssh = [
      { hosts: ['bastion'], hashed: false, keyType: 'ssh-ed25519', keyBase64: 'K1', marker: null },
    ];
    const { verifier, requests } = setup({ openssh });
    await expect(verifier.verify(0, key('K1'))).resolves.toBe('accept');
    expect(requests).toEqual([]);
  });

  it('prompts the origin for an unknown key; acceptOnce accepts without storing', async () => {
    const { store, verifier, requests } = setup({ decision: decision('acceptOnce') });
    await expect(verifier.verify(1, key('K1'))).resolves.toBe('accept');
    expect(requests).toEqual([
      expect.objectContaining({
        kind: 'hostKey',
        connectionId: 'conn-1',
        hop: 1,
        host: 'bastion',
        port: 22,
        keyType: 'ssh-ed25519',
        fingerprintSha256: 'SHA256:K1',
      }),
    ]);
    expect(store.knownHosts.list()).toEqual([]);
    // A tunnel reconnect in the same runtime does not ask again.
    await expect(verifier.verify(1, key('K1'))).resolves.toBe('accept');
    expect(requests).toHaveLength(1);
  });

  it('acceptAndSave stores the key', async () => {
    const { store, verifier } = setup({ decision: decision('acceptAndSave') });
    await expect(verifier.verify(0, key('K1'))).resolves.toBe('accept');
    expect(store.knownHosts.list()).toEqual([
      expect.objectContaining({ host: 'bastion', port: 22, fingerprintSha256: 'SHA256:K1', source: 'suite' }),
    ]);
  });

  it('reject rejects and leaves SSH_HOST_KEY_UNKNOWN as the failure', async () => {
    const { verifier } = setup({ decision: decision('reject') });
    await expect(verifier.verify(0, key('K1'))).resolves.toBe('reject');
    expect(verifier.failure()).toMatchObject({ code: 'SSH_HOST_KEY_UNKNOWN', data: { hop: 0 } });
  });

  it('rejects a changed key in the store without prompting, with both fingerprints', async () => {
    const { store, verifier, requests } = setup({ decision: decision('acceptOnce') });
    store.knownHosts.add({
      host: 'bastion',
      port: 22,
      keyType: 'ssh-ed25519',
      fingerprintSha256: 'SHA256:OLD',
    });
    await expect(verifier.verify(2, key('NEW'))).resolves.toBe('reject');
    expect(requests).toEqual([]);
    expect(verifier.failure()).toMatchObject({
      code: 'SSH_HOST_KEY_MISMATCH',
      data: { hop: 2, expected: 'SHA256:OLD', actual: 'SHA256:NEW' },
    });
  });

  it('rejects a key OpenSSH knows differently, with both fingerprints', async () => {
    const openssh = [
      { hosts: ['bastion'], hashed: false, keyType: 'ssh-ed25519', keyBase64: 'OLD', marker: null },
    ];
    const { verifier, requests } = setup({ openssh, decision: decision('acceptOnce') });
    await expect(verifier.verify(0, key('NEW'))).resolves.toBe('reject');
    expect(requests).toEqual([]);
    expect(verifier.failure()).toMatchObject({
      code: 'SSH_HOST_KEY_MISMATCH',
      data: { hop: 0, expected: 'SHA256:OLD', actual: 'SHA256:NEW' },
    });
  });

  it('rejects a @revoked key without prompting', async () => {
    const openssh: OpenSshKnownHost[] = [
      { hosts: ['bastion'], hashed: false, keyType: 'ssh-ed25519', keyBase64: 'K1', marker: '@revoked' },
    ];
    const { verifier, requests } = setup({ openssh, decision: decision('acceptOnce') });
    await expect(verifier.verify(0, key('K1'))).resolves.toBe('reject');
    expect(requests).toEqual([]);
    expect(verifier.failure()).toMatchObject({ code: 'SSH_HOST_KEY_MISMATCH', data: { revoked: true } });
  });

  it('rejects a key that changed since it was accepted once, without prompting again (final review)', async () => {
    const { verifier, requests } = setup({ decision: decision('acceptOnce') });
    await expect(verifier.verify(0, key('K1'))).resolves.toBe('accept');
    await expect(verifier.verify(0, key('K2'))).resolves.toBe('reject');
    expect(requests).toHaveLength(1);
    expect(verifier.failure()).toMatchObject({
      code: 'SSH_HOST_KEY_MISMATCH',
      data: { expected: 'SHA256:K1', actual: 'SHA256:K2' },
    });
  });
});

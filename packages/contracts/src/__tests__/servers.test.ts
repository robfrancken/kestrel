import { describe, expect, it } from 'vitest';

import {
  isSameMachine,
  ServerDraftSchema,
  ServerSchema,
  ServerSecretKeySchema,
  type ServerDraft,
} from '../index';

// Suite integration design §3.5: shared Servers.
const hop = { alias: null, host: 'bastion.example.com', port: 22, user: 'ops', auth: 'agent', keyFile: null };
const draft: ServerDraft = {
  name: 'shop-prod',
  host: 'web1.example.com',
  port: 22,
  user: 'deploy',
  auth: 'key',
  keyPath: '~/.ssh/id_ed25519',
  jumpHosts: [hop as ServerDraft['jumpHosts'][number]],
  environment: 'production',
  color: '#dc2626',
  secretPolicy: 'store',
};

describe('ServerDraftSchema', () => {
  it('accepts a valid draft, and a Server with an id', () => {
    expect(ServerDraftSchema.parse(draft)).toEqual(draft);
    expect(ServerSchema.parse({ ...draft, id: 's1' })).toEqual({ ...draft, id: 's1' });
    expect(ServerDraftSchema.safeParse({ ...draft, color: null, jumpHosts: [] }).success).toBe(true);
  });

  it('bounds the port', () => {
    expect(ServerDraftSchema.safeParse({ ...draft, port: 0 }).success).toBe(false);
    expect(ServerDraftSchema.safeParse({ ...draft, port: 65535 }).success).toBe(true);
    expect(ServerDraftSchema.safeParse({ ...draft, port: 65536 }).success).toBe(false);
  });

  it('allows at most four jump hosts', () => {
    expect(ServerDraftSchema.safeParse({ ...draft, jumpHosts: Array(4).fill(hop) }).success).toBe(true);
    expect(ServerDraftSchema.safeParse({ ...draft, jumpHosts: Array(5).fill(hop) }).success).toBe(false);
  });

  it('rejects a malformed colour', () => {
    expect(ServerDraftSchema.safeParse({ ...draft, color: 'red' }).success).toBe(false);
    expect(ServerDraftSchema.safeParse({ ...draft, color: '#abc' }).success).toBe(false);
  });
});

describe('ServerSecretKeySchema', () => {
  it('carries a hop index on hop secrets', () => {
    for (const key of ['password', 'passphrase', 'hopPassword:2', 'hopPassphrase:0'])
      expect(ServerSecretKeySchema.safeParse(key).success, key).toBe(true);
    for (const key of ['hopPassword:x', 'hopPassword:', 'dbPassword'])
      expect(ServerSecretKeySchema.safeParse(key).success, key).toBe(false);
  });
});

// Deploy Phase 3 plan §3.6: a deploy user's Server record and the provisioning login's reach the same machine.
describe('isSameMachine', () => {
  it('matches the same host, port and jump hosts, whatever the user', () => {
    const root: ServerDraft = { ...draft, user: 'root', name: 'shop-prod (root)', auth: 'agent' };
    expect(isSameMachine(draft, root)).toBe(true);
    expect(isSameMachine(draft, { ...draft, host: 'WEB1.example.com' })).toBe(true);
    expect(
      isSameMachine(draft, { ...draft, jumpHosts: [{ ...hop, auth: 'key', keyFile: '~/.ssh/ops' }] }),
    ).toBe(true);
  });

  it('tells apart another port, host or route', () => {
    for (const other of [
      { ...draft, port: 2222 },
      { ...draft, host: 'web2.example.com' },
      { ...draft, jumpHosts: [] },
      { ...draft, jumpHosts: [{ ...hop, host: 'bastion-2.example.com' }] },
      { ...draft, jumpHosts: [{ ...hop, user: 'admin' }] },
      { ...draft, jumpHosts: [{ ...hop, port: 2200 }] },
      { ...draft, jumpHosts: [hop, hop] },
    ] as ServerDraft[])
      expect(isSameMachine(draft, other), JSON.stringify(other.jumpHosts)).toBe(false);
  });
});

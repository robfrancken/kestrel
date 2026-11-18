import { describe, expect, it } from 'vitest';

import type { SiteCaRow, SiteRecordDraft } from '#core/store/types';
import { STORES, useStore } from './fixtures';

// Sites Phase 3's tables (plan §3.2.3, §3.2.5, §3.3, §3.4; migration 019): the local CA, the recorded system changes,
// native services, shares and tunnel tokens. Every Phase 3 table comes from this one migration. Secrets are stored
// only as ciphertext with their backend. Each case runs on the memory and SQLite stores alike.

const draft = (name: string): SiteRecordDraft => ({
  name,
  slug: name,
  rootPath: `/projects/${name}`,
  projectId: null,
  environmentKey: null,
  phpSetting: 'auto',
  processes: {},
  branch: null,
});

const ca = (fingerprint: string): SiteCaRow => ({
  rootPem: '-----BEGIN CERTIFICATE-----\nroot\n-----END CERTIFICATE-----\n',
  intermediatePem: '-----BEGIN CERTIFICATE-----\nintermediate\n-----END CERTIFICATE-----\n',
  intermediateKey: { ciphertext: 'c2VhbGVk', backend: 'keychain' },
  fingerprint,
  createdAt: '2026-10-27T10:00:00.000Z',
});

describe.each(STORES)('%s store: sites Phase 3', (_name, make) => {
  const fixture = useStore(make);

  it('keeps one local CA, its key as ciphertext only, until it is removed', () => {
    const { store } = fixture;
    expect(store.siteCa.get()).toBeNull();

    store.siteCa.set(ca('a'.repeat(64)));
    store.siteCa.set(ca('b'.repeat(64)));

    expect(store.siteCa.get()).toEqual(ca('b'.repeat(64)));
    store.siteCa.remove();
    expect(store.siteCa.get()).toBeNull();
  });

  it('records one system change per kind, with its steps and details', () => {
    const { store } = fixture;
    const names = {
      kind: 'testNames' as const,
      mechanism: 'resolverFile' as const,
      steps: [
        {
          action: 'writeFile' as const,
          path: '/etc/resolver/test',
          content: 'nameserver 127.0.0.1\n',
          admin: true,
          sha256: 'c'.repeat(64),
        },
      ],
      details: { names: ['shop.test'] },
      appliedAt: '2026-10-27T10:00:00.000Z',
    };
    const trust = {
      kind: 'caTrust' as const,
      mechanism: 'userKeychain' as const,
      steps: [],
      details: { fingerprint: 'a'.repeat(64) },
      appliedAt: '2026-10-27T11:00:00.000Z',
    };

    store.siteSystemChanges.put(trust);
    store.siteSystemChanges.put(names);
    store.siteSystemChanges.put({ ...names, mechanism: 'hostsBlock' });

    expect(store.siteSystemChanges.list()).toEqual([trust, { ...names, mechanism: 'hostsBlock' }]);
    expect(store.siteSystemChanges.get('caTrust')).toEqual(trust);
    expect(store.siteSystemChanges.get('lowPorts')).toBeNull();
    store.siteSystemChanges.remove('caTrust');
    expect(store.siteSystemChanges.list().map((change) => change.kind)).toEqual(['testNames']);
  });

  it('keeps native service instances by id, running or not', () => {
    const { store } = fixture;
    const postgres = {
      id: 'postgres-17',
      kind: 'postgres' as const,
      line: '17',
      version: '17.6',
      port: 5432,
      uiPort: null,
      uiTarget: null,
      pid: 4321,
      startedAt: '2026-10-27T10:00:00.000Z',
      program: '/data/runtimes/postgres/17.6/bin/postgres',
      stopRequested: false,
      createdAt: '2026-10-27T09:00:00.000Z',
    };
    const mailpit = {
      ...postgres,
      id: 'mailpit-1',
      kind: 'mailpit' as const,
      line: '1',
      version: '1.27.0',
      port: 1025,
      uiPort: 8025,
      // #886's follow-up: the hidden port the UI listens on behind the router.
      uiTarget: 51_234,
      pid: null,
      startedAt: null,
      program: null,
    };

    store.nativeServices.put(postgres);
    store.nativeServices.put(mailpit);
    store.nativeServices.put({ ...postgres, stopRequested: true });

    expect(store.nativeServices.list()).toEqual([mailpit, { ...postgres, stopRequested: true }]);
    store.nativeServices.remove('mailpit-1');
    expect(store.nativeServices.list().map((service) => service.id)).toEqual(['postgres-17']);
  });

  it('keeps a site’s shares, and drops them with the site', () => {
    const { store } = fixture;
    const shop = store.sites.insert(draft('shop'));
    const blog = store.sites.insert(draft('blog'));
    const lan = {
      id: 'share-1',
      siteId: shop.id,
      kind: 'lan' as const,
      pid: null,
      startedAt: null,
      program: null,
      expiresAt: '2026-10-27T11:00:00.000Z',
    };
    const tunnel = {
      id: 'share-2',
      siteId: blog.id,
      kind: 'cloudflare' as const,
      pid: 999,
      startedAt: '2026-10-27T10:00:00.000Z',
      program: '/data/runtimes/cloudflared/2025.10.0/cloudflared',
      expiresAt: '2026-10-27T14:00:00.000Z',
    };

    store.siteShares.put(lan);
    store.siteShares.put(tunnel);
    expect(store.siteShares.list()).toEqual([lan, tunnel]);
    expect(() => store.siteShares.put({ ...lan, id: 'share-3', siteId: 'no-such-site' })).toThrow();

    store.sites.remove(shop.id);
    expect(store.siteShares.list()).toEqual([tunnel]);
    store.siteShares.remove('share-2');
    expect(store.siteShares.list()).toEqual([]);
  });

  it('keeps one tunnel token per provider, as ciphertext only', () => {
    const { store } = fixture;
    expect(store.tunnelSecrets.get('ngrok')).toBeNull();

    store.tunnelSecrets.set('ngrok', { ciphertext: 'c2VhbGVk', backend: 'keychain' });
    store.tunnelSecrets.set('ngrok', { ciphertext: 'bmV3ZXI=', backend: 'keychain' });

    expect(store.tunnelSecrets.get('ngrok')).toEqual({ ciphertext: 'bmV3ZXI=', backend: 'keychain' });
    expect(store.tunnelSecrets.get('expose')).toBeNull();
    store.tunnelSecrets.set('ngrok', null);
    expect(store.tunnelSecrets.get('ngrok')).toBeNull();
  });
});

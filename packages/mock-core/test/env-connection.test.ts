import { describe, expect, it } from 'vitest';

import { PROJECT_IDS } from '../src/testing';
import { setup } from './helpers';

// B7 (2.72.0; WP 13.23) in the mock: the connection form filled from a seeded site's `.env` fixture, and a save or test
// that takes its password from `.env`, refused `envChanged` when the form's check isn't the one it was filled with.

describe('a connection from a site’s .env', () => {
  it('fills the form from shop’s .env, linked to its environment, its password left in the core', async () => {
    const { core, close } = setup({ scenario: 'sites' });
    try {
      const sites = await core.sites.list({});
      const byName = (name: string) => sites.find((site) => site.name === name)!.id;
      const shop = await core.connections.fromEnv({ siteId: byName('shop') });
      expect(shop.draft).toMatchObject({ engine: 'mysql', host: '127.0.0.1', port: 3306, database: 'shop' });
      expect(shop.draft.secrets).toBeUndefined();
      expect(shop.passwordFrom).toMatchObject({ kind: 'env', siteId: byName('shop') });
      expect(shop.link).toEqual({ projectId: PROJECT_IDS.shop, environmentKey: 'local', tag: 'local' });

      const saved = await core.connections.save({ draft: shop.draft, passwordFrom: shop.passwordFrom! });
      expect(saved.storedSecrets).toEqual(['dbPassword']);
      await expect(
        core.connections.save({
          draft: shop.draft,
          passwordFrom: { ...shop.passwordFrom!, check: 'x'.repeat(43) },
        }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'envChanged' } });
      await expect(
        core.connections.save({
          draft: { ...shop.draft, secrets: { dbPassword: 'typed' } },
          passwordFrom: shop.passwordFrom!,
        }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

      const feature = await core.connections.fromEnv({ siteId: byName('feature-x') });
      expect(feature.passwordFrom).toBeNull();
      expect(feature.notes).toEqual([{ field: 'password', note: 'reference' }]);
      const blog = await core.connections.fromEnv({ siteId: byName('blog') });
      expect(blog).toMatchObject({ from: 'databaseUrl', link: null, draft: { engine: 'sqlite' } });
      await expect(core.connections.fromEnv({ siteId: byName('api') })).rejects.toMatchObject({
        data: { reason: 'envUnsupported' },
      });
    } finally {
      close();
    }
  });
});

// 2.84.0: the same form from a Project's root `.env`, as the mock knows it: the Project's detected `.env` database.
describe('a connection from a Project’s .env', () => {
  it('fills the form from shop’s detected .env database, linked to its Local environment', async () => {
    const { core, close } = setup({ scenario: 'projects' });
    try {
      const form = await core.connections.fromEnv({ projectId: PROJECT_IDS.shop });
      expect(form.draft).toMatchObject({
        name: 'shop',
        engine: 'mysql',
        host: '127.0.0.1',
        port: 3306,
        database: 'shop',
        user: 'shop',
        environment: 'local',
      });
      expect(form.draft.secrets).toBeUndefined();
      expect(form.passwordFrom).toMatchObject({ kind: 'projectEnv', projectId: PROJECT_IDS.shop });
      expect(form.link).toEqual({ projectId: PROJECT_IDS.shop, environmentKey: 'local', tag: 'local' });

      const saved = await core.connections.save({ draft: form.draft, passwordFrom: form.passwordFrom! });
      expect(saved.storedSecrets).toEqual(['dbPassword']);
      await expect(
        core.connections.test({
          draft: form.draft,
          passwordFrom: { ...form.passwordFrom!, check: 'x'.repeat(43) },
        }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'envChanged' } });
      await expect(core.connections.fromEnv({ projectId: 'no-such-project' })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    } finally {
      close();
    }
  });
});

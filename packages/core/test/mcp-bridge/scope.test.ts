import { mkdirSync, symlinkSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { projectForRoot } from '#core/mcp-bridge/scope';
import { agent, connection, link, project, useBridge } from './harness';

// WP 5.18 PR 2 (MCP-2, plan §3.1.5): the agent's folder picks its Project, the one whose folder is the deepest
// ancestor of the folder's real path. An agent in a Project sees the opted-in connections linked to it; one in no
// Project sees only those linked to none. Scope is a convenience, not a wall: opt-in is the gate.

describe('scope', () => {
  const f = useBridge();

  it('the deepest Project wins; no Project sees only unlinked connections', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const shop = await project(f, 'shop', [
      { key: 'local', name: 'Local', tag: 'local' },
      { key: 'live', name: 'Live', tag: 'production' },
    ]);
    const admin = await project(f, 'shop/admin');
    const shopDev = await connection(f, 'shop-dev', 'development');
    const adminDev = await connection(f, 'admin-dev', 'development');
    const loose = await connection(f, 'loose', 'development');
    await link(f, shop.id, 'local', shopDev);
    await link(f, admin.id, 'local', adminDev);

    mkdirSync(path.join(admin.root, 'src'));
    const inAdmin = await agent(f, { root: path.join(admin.root, 'src') });
    expect(inAdmin.project).toEqual({ id: admin.id, name: 'admin' });
    expect((await inAdmin.bridge.bridge.connections()).map((c) => c.id)).toEqual([adminDev]);

    mkdirSync(path.join(shop.root, 'web'));
    const inShop = await agent(f, { root: path.join(shop.root, 'web') });
    expect(inShop.project).toEqual({ id: shop.id, name: 'shop' });
    expect(await inShop.bridge.bridge.connections()).toEqual([
      expect.objectContaining({
        id: shopDev,
        environment: { tag: 'local', key: 'local', name: 'Local' },
        project: { id: shop.id, name: 'shop' },
      }),
    ]);

    for (const root of [null, f.root, path.join(f.root, 'missing')]) {
      const outside = await agent(f, { root });
      expect(outside.project, String(root)).toBeNull();
      expect((await outside.bridge.bridge.connections()).map((c) => c.id)).toEqual([loose]);
    }
  });

  it('a folder reached through a link resolves to the Project it really is in', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const shop = await project(f, 'shop');
    const alias = path.join(f.root, 'alias');
    symlinkSync(shop.root, alias);
    await expect(agent(f, { root: alias })).resolves.toMatchObject({ project: { id: shop.id } });
  });

  it('a network share is never resolved on Windows', async () => {
    const store = f.core.services.store;
    await expect(projectForRoot(store, '//host/share/shop', 'win32')).resolves.toBeNull();
    await expect(projectForRoot(store, '\\\\host\\share\\shop', 'win32')).resolves.toBeNull();
  });

  // Review of #427, item 8, and of #434: macOS mounts /net/<host> on first access, and Linux's autofs does too where
  // it's set up, so realpath there would reach the network.
  it('a /net automount is never resolved on macOS or Linux', async () => {
    const store = f.core.services.store;
    for (const platform of ['darwin', 'linux'] as const) {
      await expect(projectForRoot(store, '/net/host/shop', platform)).resolves.toBeNull();
      await expect(projectForRoot(store, '/net', platform)).resolves.toBeNull();
    }
  });
});

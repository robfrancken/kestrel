import { readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { freshDataDir, launch, mainHook, removeDataDir } from './launch';

// WP 1.8 item 1 and acceptance criterion 2 (window part): window ids, state restore, and workspace clean-up.

const readState = (dataDir: string): { windows: { id: string }[] } =>
  JSON.parse(readFileSync(path.join(dataDir, 'windows.json'), 'utf8')) as { windows: { id: string }[] };

test('window bounds and ids are restored after a relaunch', async () => {
  const dataDir = freshDataDir();
  const bounds = { x: 120, y: 140, width: 1000, height: 700 };
  try {
    const first = await launch(dataDir);
    await first.firstWindow();
    const [id] = await mainHook(first, 'windowIds');
    await first.evaluate(({ BrowserWindow }, b) => BrowserWindow.getAllWindows()[0]?.setBounds(b), bounds);
    await first.close();

    const second = await launch(dataDir);
    try {
      await second.firstWindow();
      expect(await mainHook(second, 'windowIds')).toEqual([id]);
      const restored = await second.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]?.getBounds(),
      );
      expect(restored).toEqual(bounds);
    } finally {
      await second.close();
    }
  } finally {
    removeDataDir(dataDir);
  }
});

test('two windows get distinct UUIDv7 ids that survive a relaunch', async () => {
  const dataDir = freshDataDir();
  try {
    const first = await launch(dataDir);
    await first.firstWindow();
    await mainHook(first, 'newWindow', {});
    const ids = await mainHook(first, 'windowIds');
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids)
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    await first.close();

    const second = await launch(dataDir);
    try {
      await second.firstWindow();
      await expect.poll(() => mainHook(second, 'windowIds')).toHaveLength(2);
      expect([...(await mainHook(second, 'windowIds'))].sort()).toEqual([...ids].sort());
    } finally {
      await second.close();
    }
  } finally {
    removeDataDir(dataDir);
  }
});

test('closing a window deletes its workspace; quitting keeps every window for restore', async () => {
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  try {
    await app.firstWindow();
    const second = await mainHook(app, 'newWindow', {});
    await mainHook(app, 'closeWindow', second);
    await expect.poll(() => mainHook(app, 'deletedWorkspaces')).toEqual([second]);
    await expect.poll(() => readState(dataDir).windows.map((w) => w.id)).not.toContain(second);
    const [remaining] = await mainHook(app, 'windowIds');
    await app.close();
    expect(readState(dataDir).windows.map((w) => w.id)).toEqual([remaining]);
  } finally {
    removeDataDir(dataDir);
  }
});

test('newWindow passes the connection id to the new window', async () => {
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  try {
    await app.firstWindow();
    const id = await mainHook(app, 'newWindow', { connectionId: 'conn-42' });
    await expect.poll(() => mainHook(app, 'windowUrl', id)).toContain('connectionId=');
    const url = await mainHook(app, 'windowUrl', id);
    expect(new URL(url).searchParams.get('connectionId')).toBe('conn-42');
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});

test('windows have the minimum size of 800 × 500', async () => {
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  try {
    await app.firstWindow();
    const min = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getMinimumSize());
    expect(min).toEqual([800, 500]);
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  byTestId,
  click,
  inert,
  mountSites,
  showSites,
  sidebarMenuItem,
  textOf,
  type,
  until,
  waitFor,
  watchParams,
  type TestApp,
} from './helpers';

// S3 storage (brief 2026-11-14, B8; 2.78.0; WP 13.25) on the mock's `sites` scenario, a Mac where RustFS has a build:
// install and start s3-1, open its console in the system browser, manage its buckets (Empty and Remove each want the
// name typed, then the destructive rung), and copy its .env lines through the core, which alone holds the secret key.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

const state = (id: string): string => byTestId(`sites.native.${id}`)?.dataset['state'] ?? '';
const bucket = (part: string): string => `sites.native.s3-1.buckets.${part}`;

async function runningS3(target: TestApp): Promise<void> {
  await showSites(target);
  await sidebarMenuItem('sites.native.open');
  await waitFor('sites.native.panel');
  await until(() => byTestId('sites.native.s3-1.install') !== null);
  await click('sites.native.s3-1.install');
  await waitFor('sites.runtimes.confirm.dialog');
  await click('sites.runtimes.confirm');
  await until(() => state('s3-1') === 'stopped');
  await click('sites.native.s3-1.start');
  await until(() => state('s3-1') === 'running');
}

describe('S3 storage', () => {
  it('opens RustFS’s console on loopback, and copies its .env lines through the core', async () => {
    app = await mountSites();
    await runningS3(app);
    const open = vi.spyOn(app.shell.platform, 'openExternal').mockResolvedValue();
    await click('sites.native.s3-1.openConsole');
    expect(open).toHaveBeenCalledWith('http://127.0.0.1:9001/rustfs/console/');
    // The secret key is a hidden line: the window never has it, so Copy asks the core to put the lines on the
    // clipboard, and writes nothing itself.
    const copies = watchParams(app, 'sites.services.copyEnv');
    const written = vi.spyOn(app.shell.platform.clipboard, 'writeText');
    await click('sites.native.s3-1.env.copy');
    await until(() => copies.length === 1);
    expect(copies[0]).toMatchObject({
      lines: expect.arrayContaining([{ key: 'AWS_SECRET_ACCESS_KEY', value: '', hidden: true }]) as unknown[],
    });
    expect(written).not.toHaveBeenCalled();
  });

  it('lists the buckets while it runs, and creates one with a name S3 takes', async () => {
    app = await mountSites();
    await runningS3(app);
    await waitFor(bucket('shop-uploads'));
    expect(textOf(bucket('shop-uploads'))).toContain('shop-uploads');
    expect(inert(bucket('create'))).toBe(true);
    await type(bucket('name'), 'Not_Valid');
    expect(byTestId(bucket('invalid'))).not.toBeNull();
    expect(inert(bucket('create'))).toBe(true);
    const created = watchParams(app, 'sites.native.entities.create');
    await type(bucket('name'), 'media');
    expect(byTestId(bucket('invalid'))).toBeNull();
    await click(bucket('create'));
    await until(() => byTestId(bucket('media')) !== null);
    expect(created).toEqual([{ id: 's3-1', kind: 'bucket', name: 'media' }]);
    expect((byTestId(bucket('name')) as HTMLInputElement).value).toBe('');
  });

  it('removes a bucket only once its name is typed, then after the destructive rung', async () => {
    app = await mountSites();
    await runningS3(app);
    await waitFor(bucket('shop-uploads'));
    const removed = watchParams(app, 'sites.native.entities.remove');
    await click(bucket('shop-uploads.remove'));
    await waitFor('sites.native.buckets.dialog');
    expect(textOf('sites.native.buckets.dialog')).toContain('Remove shop-uploads?');
    const confirm = () => inert('sites.native.buckets.dialog.confirm');
    expect(confirm()).toBe(true);
    await type('sites.native.buckets.dialog.typed', 'shop');
    expect(confirm()).toBe(true);
    await type('sites.native.buckets.dialog.typed', 'shop-uploads');
    expect(confirm()).toBe(false);
    await click('sites.native.buckets.dialog.confirm');
    await click('projects.confirm.run');
    await until(() => removed.length === 1);
    expect(removed[0]).toEqual({ id: 's3-1', kind: 'bucket', name: 'shop-uploads', typed: 'shop-uploads' });
    await until(() => byTestId(bucket('shop-uploads')) === null);
    expect(byTestId(bucket('empty'))).not.toBeNull();
  });
});

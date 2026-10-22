import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { EXPLAIN_EXPORT_MAX_BYTES } from '@suite/contracts';
import { createCoreClient, createMemoryPair, type CoreClient } from '@suite/rpc';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { exportPlan } from '#core/explain/export';
import { pathGrantsOf } from '#core/files';
import { silentLogger, startCore, type CoreHandle } from '#core/index';

// explain.export (WP 5.9 plan §2.6, Task E3): the renderer builds the file, and the core writes it, atomically, only
// to the path the user chose in main's save dialog, with the format's extension and within EXPLAIN_EXPORT_MAX_BYTES.

/** A one-pixel PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'explain-export-')));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('exportPlan', () => {
  it('writes JSON and SVG as text, and a PNG from its base64', async () => {
    await exportPlan(path.join(root, 'plan.json'), 'json', '{"engine":"postgres"}');
    await exportPlan(path.join(root, 'plan.svg'), 'svg', '<svg/>');
    await exportPlan(path.join(root, 'plan.png'), 'png', PNG.toString('base64'));
    expect(readFileSync(path.join(root, 'plan.json'), 'utf8')).toBe('{"engine":"postgres"}');
    expect(readFileSync(path.join(root, 'plan.svg'), 'utf8')).toBe('<svg/>');
    expect(readFileSync(path.join(root, 'plan.png')).equals(PNG)).toBe(true);
  });

  it('refuses a .json path for format png', async () => {
    const file = path.join(root, 'plan.json');
    await expect(exportPlan(file, 'png', PNG.toString('base64'))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(existsSync(file)).toBe(false);
  });

  it('refuses more than EXPLAIN_EXPORT_MAX_BYTES', async () => {
    const file = path.join(root, 'plan.json');
    await expect(exportPlan(file, 'json', 'x'.repeat(EXPLAIN_EXPORT_MAX_BYTES + 1))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(existsSync(file)).toBe(false);
  });

  it('refuses a network path, a folder, and a folder that does not exist', async () => {
    await expect(exportPlan('//server/share/plan.json', 'json', '{}')).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: expect.stringContaining('network') as unknown,
    });
    await expect(exportPlan(path.join(root, 'missing', 'plan.json'), 'json', '{}')).rejects.toMatchObject({
      code: 'IO_ERROR',
    });
  });
});

describe('explain.export', () => {
  let core: CoreHandle;
  let client: CoreClient;
  beforeEach(() => {
    core = startCore({
      parentPort: null,
      paths: {
        dataDir: path.join(root, 'data'),
        tempDir: path.join(root, 'tmp'),
        logsDir: path.join(root, 'logs'),
      },
      logger: silentLogger,
      validateResults: true,
    });
    const [a, b] = createMemoryPair();
    core.connect(b);
    client = createCoreClient(a, { windowId: 'w1', validateResults: true });
  });
  afterEach(() => core.close());

  it("refuses a path that wasn't granted", async () => {
    const file = path.join(root, 'plan.json');
    await expect(client.explain.export({ path: file, format: 'json', data: '{}' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notChosen' },
    });
    expect(existsSync(file)).toBe(false);
  });

  it('writes JSON, SVG and PNG to a granted path', async () => {
    for (const [format, data] of [
      ['json', '{}'],
      ['svg', '<svg/>'],
      ['png', PNG.toString('base64')],
    ] as const) {
      const file = path.join(root, `plan.${format}`);
      await pathGrantsOf(core.services).grant('write', [file]);
      await expect(client.explain.export({ path: file, format, data })).resolves.toBeNull();
      expect(existsSync(file)).toBe(true);
    }
    expect(readFileSync(path.join(root, 'plan.png')).equals(PNG)).toBe(true);
  });

  it('refuses a read grant for a write', async () => {
    const file = path.join(root, 'plan.json');
    await pathGrantsOf(core.services).grant('read', [file]);
    await expect(client.explain.export({ path: file, format: 'json', data: '{}' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });
});

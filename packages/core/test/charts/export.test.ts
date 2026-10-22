import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { CHART_EXPORT_MAX_BYTES } from '@suite/contracts';
import { createCoreClient, createMemoryPair, type CoreClient } from '@suite/rpc';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { pathGrantsOf } from '#core/files';
import { silentLogger, startCore, type CoreHandle } from '#core/index';
import type { Logger } from '#core/services';

// chart.export (WP 5.15 plan §2.8, Task 3.2): the renderer draws the chart as SVG or PNG, and the core writes it,
// atomically, only to the path the user chose in main's save dialog, with the format's extension, within
// CHART_EXPORT_MAX_BYTES, and never logs it.

/** A one-pixel PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);
const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><text>total by status</text></svg>';

let root: string;
let core: CoreHandle;
let client: CoreClient;
let logged: string[];

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'chart-export-')));
  logged = [];
  const record =
    (level: string) =>
    (...args: unknown[]): void =>
      void logged.push(`${level} ${JSON.stringify(args)}`);
  const logger: Logger = {
    ...silentLogger,
    error: record('error'),
    warn: record('warn'),
    info: record('info'),
    debug: record('debug'),
  };
  core = startCore({
    parentPort: null,
    paths: {
      dataDir: path.join(root, 'data'),
      tempDir: path.join(root, 'tmp'),
      logsDir: path.join(root, 'logs'),
    },
    logger,
    validateResults: true,
  });
  const [a, b] = createMemoryPair();
  core.connect(b);
  client = createCoreClient(a, { windowId: 'w1', validateResults: true });
});

afterEach(() => {
  core.close();
  rmSync(root, { recursive: true, force: true });
});

const at = (name: string) => path.join(root, name);

describe('chart.export', () => {
  it('writes SVG as text, and a PNG from its base64, to granted paths', async () => {
    await pathGrantsOf(core.services).grant('write', [at('chart.svg'), at('chart.png')]);
    await expect(client.chart.export({ path: at('chart.svg'), format: 'svg', data: SVG })).resolves.toBeNull();
    await expect(
      client.chart.export({ path: at('chart.png'), format: 'png', data: PNG.toString('base64') }),
    ).resolves.toBeNull();
    expect(readFileSync(at('chart.svg'), 'utf8')).toBe(SVG);
    expect(readFileSync(at('chart.png')).equals(PNG)).toBe(true);
  });

  it("refuses a path that wasn't granted, and a read grant for a write", async () => {
    await expect(client.chart.export({ path: at('chart.svg'), format: 'svg', data: SVG })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notChosen' },
    });
    await pathGrantsOf(core.services).grant('read', [at('read.svg')]);
    await expect(client.chart.export({ path: at('read.svg'), format: 'svg', data: SVG })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(existsSync(at('chart.svg')) || existsSync(at('read.svg'))).toBe(false);
  });

  it('refuses a granted path whose extension is another format’s, too much data, and a network path', async () => {
    await pathGrantsOf(core.services).grant('write', [at('chart.svg')]);
    await expect(
      client.chart.export({ path: at('chart.svg'), format: 'png', data: PNG.toString('base64') }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(
      client.chart.export({ path: at('chart.svg'), format: 'svg', data: 'x'.repeat(CHART_EXPORT_MAX_BYTES + 1) }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(
      client.chart.export({ path: '//server/share/chart.svg', format: 'svg', data: SVG }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(existsSync(at('chart.svg'))).toBe(false);
  });

  it('never logs what it writes', async () => {
    const secretish = '<svg xmlns="http://www.w3.org/2000/svg"><text>customers_private_label</text></svg>';
    await pathGrantsOf(core.services).grant('write', [at('chart.svg')]);
    await client.chart.export({ path: at('chart.svg'), format: 'svg', data: secretish });
    await client.chart.export({ path: at('denied.svg'), format: 'svg', data: secretish }).catch(() => undefined);
    expect(logged.join('\n')).not.toContain('customers_private_label');
  });
});

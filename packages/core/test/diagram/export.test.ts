import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { DIAGRAM_EXPORT_MAX_BYTES } from '@suite/contracts';
import { createCoreClient, createMemoryPair, type CoreClient } from '@suite/rpc';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { pathGrantsOf } from '#core/files';
import { silentLogger, startCore, type CoreHandle } from '#core/index';
import type { Logger } from '#core/services';

// diagram.export (WP 5.8 plan §2.8, Task 3.2): the renderer builds the SVG, PNG or Mermaid text, and the core writes
// it, atomically, only to the path the user chose in main's save dialog, with the format's extension, within
// DIAGRAM_EXPORT_MAX_BYTES, and never logs it.

/** A one-pixel PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);
const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><text>orders</text></svg>';
const MERMAID = 'erDiagram\n  orders {\n    integer id PK\n  }\n';

let root: string;
let core: CoreHandle;
let client: CoreClient;
let logged: string[];

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'diagram-export-')));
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

describe('diagram.export', () => {
  it('writes SVG and Mermaid as text, and a PNG from its base64, to granted paths', async () => {
    await pathGrantsOf(core.services).grant('write', [at('app.svg'), at('app.png'), at('app.mmd')]);
    await expect(
      client.diagram.export({ path: at('app.svg'), format: 'svg', data: SVG }),
    ).resolves.toBeNull();
    await expect(
      client.diagram.export({ path: at('app.png'), format: 'png', data: PNG.toString('base64') }),
    ).resolves.toBeNull();
    await expect(
      client.diagram.export({ path: at('app.mmd'), format: 'mmd', data: MERMAID }),
    ).resolves.toBeNull();
    expect(readFileSync(at('app.svg'), 'utf8')).toBe(SVG);
    expect(readFileSync(at('app.png')).equals(PNG)).toBe(true);
    expect(readFileSync(at('app.mmd'), 'utf8')).toBe(MERMAID);
  });

  it("refuses a path that wasn't granted, and a read grant for a write", async () => {
    await expect(
      client.diagram.export({ path: at('app.svg'), format: 'svg', data: SVG }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notChosen' },
    });
    await pathGrantsOf(core.services).grant('read', [at('read.svg')]);
    await expect(
      client.diagram.export({ path: at('read.svg'), format: 'svg', data: SVG }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(existsSync(at('app.svg')) || existsSync(at('read.svg'))).toBe(false);
  });

  it('refuses a granted path whose extension is another format’s, and too much data', async () => {
    await pathGrantsOf(core.services).grant('write', [at('app.svg')]);
    await expect(
      client.diagram.export({ path: at('app.svg'), format: 'png', data: PNG.toString('base64') }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(
      client.diagram.export({
        path: at('app.svg'),
        format: 'svg',
        data: 'x'.repeat(DIAGRAM_EXPORT_MAX_BYTES + 1),
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(existsSync(at('app.svg'))).toBe(false);
  });

  it('refuses a network path', async () => {
    await expect(
      client.diagram.export({ path: '//server/share/app.svg', format: 'svg', data: SVG }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('never logs what it writes', async () => {
    const secretish = '<svg xmlns="http://www.w3.org/2000/svg"><text>customers_private_table</text></svg>';
    await pathGrantsOf(core.services).grant('write', [at('app.svg')]);
    await client.diagram.export({ path: at('app.svg'), format: 'svg', data: secretish });
    await client.diagram
      .export({ path: at('denied.svg'), format: 'svg', data: secretish })
      .catch(() => undefined);
    expect(logged.join('\n')).not.toContain('customers_private_table');
  });
});

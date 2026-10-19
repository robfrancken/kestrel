import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createCoreClient, createMemoryPair, type CoreClient } from '@suite/rpc';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { pathGrantsOf } from '#core/files';
import { silentLogger, startCore, type CoreHandle } from '#core/index';

// code.exportMarkdown through startCore (query-lens design §6.3): it writes only the path the user chose in the save
// dialog (review of #102), checked before anything touches the disk.

let root: string;
let core: CoreHandle;
let client: CoreClient;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'code-export-handler-')));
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
afterEach(() => {
  core.close();
  rmSync(root, { recursive: true, force: true });
});

describe('code.exportMarkdown', () => {
  it('writes only the path chosen in the save dialog', async () => {
    const file = path.join(root, 'run.md');
    const notChosen = { code: 'INVALID_INPUT', data: { reason: 'notChosen' } };
    await expect(client.code.exportMarkdown({ path: file, markdown: '# Run\n' })).rejects.toMatchObject(
      notChosen,
    );
    expect(existsSync(file)).toBe(false);
    // Chosen to read is not chosen to write.
    writeFileSync(file, 'mine');
    await pathGrantsOf(core.services).grant('read', [file]);
    await expect(client.code.exportMarkdown({ path: file, markdown: '# Run\n' })).rejects.toMatchObject(
      notChosen,
    );
    expect(readFileSync(file, 'utf8')).toBe('mine');
    await pathGrantsOf(core.services).grant('write', [file]);
    await expect(client.code.exportMarkdown({ path: file, markdown: '# Run\n' })).resolves.toBeNull();
    expect(readFileSync(file, 'utf8')).toBe('# Run\n');
  });
});

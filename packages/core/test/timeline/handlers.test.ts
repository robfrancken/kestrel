import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createCoreClient, createMemoryPair, type CoreClient } from '@suite/rpc';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { pathGrantsOf, savedGrantsOf } from '#core/files';
import { silentLogger, startCore, type CoreHandle } from '#core/index';

// timeline.export through startCore (suite principles §6): it writes only the path the user chose in the save dialog
// (ROB-99).

let root: string;
let core: CoreHandle;
let client: CoreClient;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'timeline-handlers-')));
  mkdirSync(path.join(root, 'project'));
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

describe('timeline.export', () => {
  it('writes only to the path chosen in the save dialog', async () => {
    await savedGrantsOf(core.services).grant('project', [path.join(root, 'project')]);
    const project = await client.projects.create({ rootPath: path.join(root, 'project') });
    const filePath = path.join(root, 'timeline.md');
    const params = { projectId: project.id, format: 'markdown' as const, filePath, filter: {} };
    await expect(client.timeline.export(params)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notChosen' },
    });
    expect(existsSync(filePath)).toBe(false);
    await pathGrantsOf(core.services).grant('write', [filePath]);
    await expect(client.timeline.export(params)).resolves.toMatchObject({ count: 0 });
    expect(readFileSync(filePath, 'utf8')).toContain('| Time |');
  });
});

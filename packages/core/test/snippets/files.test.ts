import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { SNIPPET_FILE_MAX_BYTES, type SnippetFileEntry } from '@suite/contracts';
import { createCoreClient, createMemoryPair, type CoreClient } from '@suite/rpc';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { pathGrantsOf } from '#core/files';
import { silentLogger, startCore, type CoreHandle } from '#core/index';

// snippets.readFile and .writeFile (WP 5.13 PR 7): the core reads and writes snippet files only at a path the user
// chose in main's dialog, reads at most SNIPPET_FILE_MAX_BYTES of a regular file, and keeps only the entries that
// pass the contract's schema. The text is untrusted: nothing in it runs.

const entry = (name: string, prefix: string | null = null): SnippetFileEntry => ({
  name,
  prefix,
  description: '',
  body: 'SELECT * FROM ${1:table} LIMIT ${2:100}',
});

let root: string;
let core: CoreHandle;
let client: CoreClient;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'snippet-files-')));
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

const grant = (kind: 'read' | 'write', file: string) => pathGrantsOf(core.services).grant(kind, [file]);

describe('snippets.readFile', () => {
  it('reads a granted file', async () => {
    const file = path.join(root, 'team.json');
    writeFileSync(file, JSON.stringify({ version: 1, snippets: [entry('Select all', 'selall')] }));
    await grant('read', file);
    expect(await client.snippets.readFile({ path: file })).toEqual({
      snippets: [entry('Select all', 'selall')],
      skipped: 0,
    });
  });

  it('refuses a path nobody picked, and a write grant', async () => {
    const file = path.join(root, 'team.json');
    writeFileSync(file, JSON.stringify({ version: 1, snippets: [] }));
    await expect(client.snippets.readFile({ path: file })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notChosen' },
    });
    await grant('write', file);
    await expect(client.snippets.readFile({ path: file })).rejects.toMatchObject({
      data: { reason: 'notChosen' },
    });
  });

  it('refuses a file over SNIPPET_FILE_MAX_BYTES', async () => {
    const file = path.join(root, 'huge.json');
    writeFileSync(file, Buffer.alloc(SNIPPET_FILE_MAX_BYTES + 1, 0x20));
    await grant('read', file);
    await expect(client.snippets.readFile({ path: file })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'tooLarge' },
    });
  });

  it('refuses a folder as not a snippet file', async () => {
    const folder = path.join(root, 'folder.json');
    mkdirSync(folder);
    await grant('read', folder);
    await expect(client.snippets.readFile({ path: folder })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'invalidFile' },
    });
  });

  it('names the line of text that is not JSON, and never quotes the file', async () => {
    const file = path.join(root, 'broken.json');
    writeFileSync(file, '{\n  "version": 1,\n  "snippets": [ "a" "secret-token-123" ]\n}');
    await grant('read', file);
    const error: unknown = await client.snippets.readFile({ path: file }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'invalidFile', line: 3 } });
    expect(JSON.stringify(error)).not.toContain('secret-token-123');
  });

  it('skips invalid entries and counts them, and strips a BOM', async () => {
    const file = path.join(root, 'mixed.json');
    const snippets = [entry('A', 'a'), { name: 'No body' }, entry('B', 'bad prefix'), entry('C')];
    writeFileSync(file, `\uFEFF${JSON.stringify({ version: 1, snippets })}`);
    await grant('read', file);
    expect(await client.snippets.readFile({ path: file })).toEqual({
      snippets: [entry('A', 'a'), entry('C')],
      skipped: 2,
    });
  });
});

describe('snippets.writeFile', () => {
  it('writes a granted .json file atomically, without ids, and reads it back the same', async () => {
    const file = path.join(root, 'out.json');
    const snippets = [entry('Select all', 'selall'), entry('Count')];
    await expect(client.snippets.writeFile({ path: file, snippets })).rejects.toMatchObject({
      data: { reason: 'notChosen' },
    });
    expect(existsSync(file)).toBe(false);
    await grant('write', file);
    await expect(client.snippets.writeFile({ path: file, snippets })).resolves.toBeNull();
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ version: 1, snippets });
    await grant('read', file);
    expect(await client.snippets.readFile({ path: file })).toEqual({ snippets, skipped: 0 });
  });

  it('writes only a .json path', async () => {
    const file = path.join(root, 'out.sql');
    await grant('write', file);
    await expect(client.snippets.writeFile({ path: file, snippets: [entry('A')] })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(existsSync(file)).toBe(false);
  });
});

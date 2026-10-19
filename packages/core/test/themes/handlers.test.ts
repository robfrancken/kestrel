import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { BUILTIN_THEME_IDS, type CoreEvents, type ThemeFile } from '@suite/contracts';
import { createCoreClient, createMemoryPair, type CoreClient } from '@suite/rpc';
import yazl from 'yazl';
import { afterEach, describe, expect, it } from 'vitest';

import { pathGrantsOf } from '#core/files';
import { silentLogger, startCore, type CoreHandle } from '#core/index';
import { serializeThemeFile } from '#core/themes/files';

// themes.* through startCore and a real RPC client: import of every format, save, remove, and the watched folder.

const FIXTURES = path.join(import.meta.dirname, 'fixtures');
const settle = (ms = 700) => new Promise((resolve) => setTimeout(resolve, ms));

const handles: CoreHandle[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-theme-handlers-'));
  dirs.push(dir);
  return dir;
}

/**
 * A core on a fresh data folder, a client, the themes.changed events that client sees, and `choose`: the file picked in
 * the import's open dialog (ROB-99).
 */
function start(): {
  client: CoreClient;
  dataDir: string;
  changes: CoreEvents['themes.changed'][];
  choose: (file: string) => Promise<string>;
} {
  const dataDir = temp();
  const core = startCore({
    parentPort: null,
    paths: { dataDir, tempDir: path.join(dataDir, 'tmp'), logsDir: path.join(dataDir, 'logs') },
    logger: silentLogger,
    validateResults: true,
  });
  handles.push(core);
  const [client, server] = createMemoryPair();
  core.connect(server);
  const typed = createCoreClient(client, { windowId: 'w1', validateResults: true });
  const changes: CoreEvents['themes.changed'][] = [];
  typed.on('themes.changed', (payload) => changes.push(payload));
  const choose = async (file: string): Promise<string> => {
    await pathGrantsOf(core.services).grant('read', [file]);
    return file;
  };
  return { client: typed, dataDir, changes, choose };
}

const copy = (name: string, to = path.basename(name)): string => {
  const file = path.join(temp(), to);
  copyFileSync(path.join(FIXTURES, name), file);
  return file;
};

async function vsix(themes: { label: string; uiTheme: string; file: string }[]): Promise<string> {
  const archive = new yazl.ZipFile();
  const contributes = themes.map((t) => ({ label: t.label, uiTheme: t.uiTheme, path: `./themes/${t.file}` }));
  archive.addBuffer(
    Buffer.from(JSON.stringify({ contributes: { themes: contributes } })),
    'extension/package.json',
  );
  for (const t of themes)
    archive.addBuffer(readFileSync(path.join(FIXTURES, 'vscode', t.file)), `extension/themes/${t.file}`);
  archive.end();
  const chunks: Buffer[] = [];
  for await (const chunk of archive.outputStream) chunks.push(chunk as Buffer);
  const file = path.join(temp(), 'two-themes.vsix');
  writeFileSync(file, Buffer.concat(chunks));
  return file;
}

const midnight: ThemeFile = {
  version: 1,
  name: 'Midnight',
  kind: 'dark',
  extends: 'nord',
  tokens: { primary: '#88c0d0' },
};

describe('themes.import', () => {
  it('converts a VS Code JSON theme without saving it', async () => {
    const { client, choose } = start();
    const result = await client.themes.import({ path: await choose(copy('vscode/dark_vs.json')) });
    expect(result).toMatchObject({
      format: 'vscode-json',
      fileName: 'dark-visual-studio',
      choices: [],
      picked: 0,
      file: { name: 'Dark (Visual Studio)', kind: 'dark', extends: 'graphite' },
      theme: { id: 'custom:dark-visual-studio', kind: 'dark' },
    });
    expect(result.theme.tokens.background).toBe('#1e1e1e');
    expect((await client.themes.list()).map((s) => s.id)).toEqual([...BUILTIN_THEME_IDS]);
  });

  it('returns a {brand} theme file as it is', async () => {
    const { client, choose } = start();
    const file = await choose(copy('native/midnight.json'));
    const result = await client.themes.import({ path: file });
    expect(result.format).toBe('native');
    expect(result.file).toEqual(JSON.parse(readFileSync(file, 'utf8')));
    expect(result.fileName).toBe('midnight');
  });

  it('offers the themes of a .vsix and converts the one picked', async () => {
    const { client, choose } = start();
    const file = await choose(
      await vsix([
        { label: 'Dark Modern', uiTheme: 'vs-dark', file: 'dark_vs.json' },
        { label: 'Solarized Light', uiTheme: 'vs', file: 'solarized-light-color-theme.json' },
      ]),
    );
    const first = await client.themes.import({ path: file });
    expect(first).toMatchObject({
      format: 'vscode-vsix',
      choices: [
        { index: 0, label: 'Dark Modern' },
        { index: 1, label: 'Solarized Light' },
      ],
      picked: 0,
      file: { kind: 'dark' },
    });
    const second = await client.themes.import({ path: file, pick: 1 });
    expect(second).toMatchObject({ picked: 1, file: { kind: 'light', extends: 'graphite-light' } });
    await expect(client.themes.import({ path: file, pick: 2 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('refuses other file types, other JSON and broken JSON', async () => {
    const { client, choose } = start();
    const dir = temp();
    const write = (name: string, text: string) => {
      writeFileSync(path.join(dir, name), text);
      return path.join(dir, name);
    };
    await expect(
      client.themes.import({ path: await choose(write('theme.txt', '{}')) }),
    ).rejects.toMatchObject({
      code: 'THEME_INVALID',
      data: { reason: 'unsupportedType' },
    });
    await expect(
      client.themes.import({ path: await choose(write('package.json', '{"name": "x"}')) }),
    ).rejects.toMatchObject({
      code: 'THEME_INVALID',
      data: { reason: 'notATheme' },
    });
    await expect(
      client.themes.import({ path: await choose(write('bad.json', '{\n  "colors": oops\n}')) }),
    ).rejects.toMatchObject({
      code: 'THEME_INVALID',
      data: { reason: 'syntax', line: 2 },
    });
    await expect(
      client.themes.import({
        path: await choose(write('native.json', '{"version": 1, "kind": "dark", "name": ""}')),
      }),
    ).rejects.toMatchObject({ code: 'THEME_INVALID', data: { reason: 'notATheme' } });
  });

  it('refuses JSON nested too deep as a syntax error', async () => {
    const { client, choose } = start();
    const file = path.join(temp(), 'deep.json');
    writeFileSync(file, '['.repeat(100_000));
    await expect(client.themes.import({ path: await choose(file) })).rejects.toMatchObject({
      code: 'THEME_INVALID',
      data: { reason: 'syntax' },
    });
  });

  it('refuses a path that is not a regular file without reading it', async ({ skip }) => {
    if (process.platform === 'win32') skip('no /dev/zero or FIFOs on Windows');
    const { client, choose } = start();
    const dir = temp();
    symlinkSync('/dev/zero', path.join(dir, 'zero.json'));
    execFileSync('mkfifo', [path.join(dir, 'pipe.json')]);
    execFileSync('mkfifo', [path.join(dir, 'pipe.vsix')]);
    for (const name of ['zero.json', 'pipe.json', 'pipe.vsix']) {
      await expect(
        client.themes.import({ path: await choose(path.join(dir, name)) }),
        name,
      ).rejects.toMatchObject({
        code: 'THEME_INVALID',
        data: { reason: 'notATheme' },
      });
    }
  });

  it('refuses a .json over 1 MB', async () => {
    const { client, choose } = start();
    const file = path.join(temp(), 'huge.json');
    writeFileSync(file, `{"colors": {}, "pad": "${'x'.repeat(1024 * 1024)}"}`);
    await expect(client.themes.import({ path: await choose(file) })).rejects.toMatchObject({
      code: 'THEME_INVALID',
      data: { reason: 'tooLarge' },
    });
  });

  it('reads only a file chosen in the open dialog', async () => {
    const { client } = start();
    await expect(client.themes.import({ path: copy('vscode/dark_vs.json') })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notChosen' },
    });
  });

  it("reads the file it checked, not one a link's `..` leads to (review of #102)", async ({ skip }) => {
    const { client, choose } = start();
    const root = realpathSync(temp());
    const [chosen, elsewhere] = [path.join(root, 'D'), path.join(root, 'W')];
    mkdirSync(chosen);
    mkdirSync(path.join(elsewhere, 'sub'), { recursive: true });
    writeFileSync(path.join(chosen, 'theme.json'), serializeThemeFile({ ...midnight, name: 'Mine' }));
    writeFileSync(path.join(elsewhere, 'theme.json'), serializeThemeFile({ ...midnight, name: 'Other' }));
    try {
      symlinkSync(path.join(elsewhere, 'sub'), path.join(chosen, 'L'));
    } catch {
      skip('symlinks need a privilege here');
    }
    await choose(path.join(chosen, 'theme.json'));
    // Checked as D/theme.json (the text resolves `..`); the system resolves D/L/.. through the link, to W.
    const result = await client.themes.import({
      path: `${path.join(chosen, 'L')}${path.sep}..${path.sep}theme.json`,
    });
    expect(result.file.name).toBe('Mine');
  });

  it('answers IO_ERROR for a file that is not there', async () => {
    const { client, choose } = start();
    for (const name of ['gone.json', 'gone.vsix']) {
      await expect(
        client.themes.import({ path: await choose(path.join(temp(), name)) }),
      ).rejects.toMatchObject({
        code: 'IO_ERROR',
      });
    }
  });
});

describe('the themes folder', () => {
  it('saves, lists, gets and removes a custom theme', async () => {
    const { client } = start();
    const summary = await client.themes.save({ theme: midnight, fileName: 'midnight' });
    expect(summary).toMatchObject({ id: 'custom:midnight', source: 'custom' });
    expect((await client.themes.list()).at(-1)).toEqual(summary);
    expect((await client.themes.get({ id: 'custom:midnight' })).theme.tokens.primary).toBe('#88c0d0');
    await client.themes.remove({ id: 'custom:midnight' });
    await expect(client.themes.get({ id: 'custom:midnight' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('reports a burst of edits to a theme file once, without a reload', async () => {
    const { client, dataDir, changes } = start();
    await client.themes.save({ theme: midnight, fileName: 'midnight' });
    await settle(); // the watcher's own event for the save is deduplicated
    expect(changes).toEqual([{ id: 'custom:midnight', reason: 'added' }]);
    const file = path.join(dataDir, 'themes', 'midnight.json');
    for (let i = 0; i < 10; i++) {
      writeFileSync(file, serializeThemeFile({ ...midnight, tokens: { primary: `#88c0d${i}` } }));
    }
    await settle();
    expect(changes).toEqual([
      { id: 'custom:midnight', reason: 'added' },
      { id: 'custom:midnight', reason: 'changed' },
    ]);
    expect((await client.themes.get({ id: 'custom:midnight' })).theme.tokens.primary).toBe('#88c0d9');
  });

  it('notices a theme file added and removed on disk', async () => {
    const { client, dataDir, changes } = start();
    await client.themes.list();
    await settle(200);
    const file = path.join(dataDir, 'themes', 'dropped.json');
    writeFileSync(file, serializeThemeFile(midnight));
    await settle();
    rmSync(file);
    await settle();
    expect(changes).toEqual([
      { id: 'custom:dropped', reason: 'added' },
      { id: 'custom:dropped', reason: 'removed' },
    ]);
  });

  it('reveals the folder', async () => {
    const { client, dataDir } = start();
    expect(await client.themes.reveal()).toEqual({ path: path.join(dataDir, 'themes') });
  });
});

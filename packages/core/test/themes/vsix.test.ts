import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import yauzl from 'yauzl';
import yazl from 'yazl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { listVsixThemes, readVsixTheme, VSIX_LIMITS, type VsixTheme } from '../../src/themes/vsix';

// Theming design §5: a .vsix is a zip of which only extension/package.json and the theme files it lists are read,
// within strict limits, and nothing in it is extracted or run. Archives are built here with yazl; hostile names are
// patched in afterwards, since yazl refuses to write them.

const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'vscode');
const fixture = (name: string) => readFileSync(path.join(FIXTURES, name));

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'suite-vsix-'));
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

type Entries = Record<string, string | Buffer>;

const ROOT_FILES: Entries = {
  'extension.vsixmanifest': '<PackageManifest/>',
  '[Content_Types].xml': '<Types/>',
};

const manifest = (themes: unknown[]) => JSON.stringify({ name: 'themes', contributes: { themes } }, null, 2);

const LIGHT_PLUS = { label: 'Light+', uiTheme: 'vs', path: './themes/light_plus.json' };
const DARK_PLUS = { label: 'Dark+', uiTheme: 'vs-dark', path: './themes/dark_plus.json' };

const validEntries = (): Entries => ({
  ...ROOT_FILES,
  'extension/package.json': manifest([LIGHT_PLUS]),
  'extension/themes/light_plus.json': fixture('light_plus.json'),
  'extension/themes/light_vs.json': fixture('light_vs.json'),
  'extension/README.md': '# Themes',
});

async function zip(entries: Entries): Promise<Buffer> {
  const archive = new yazl.ZipFile();
  for (const [name, content] of Object.entries(entries)) archive.addBuffer(Buffer.from(content), name);
  archive.end();
  const chunks: Buffer[] = [];
  for await (const chunk of archive.outputStream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/** Replaces every occurrence of `from` with `to` (same length): names in the local and central headers. */
function patch(buffer: Buffer, from: string, to: string): Buffer {
  expect(to.length).toBe(from.length);
  const out = Buffer.from(buffer);
  for (let at = out.indexOf(from); at !== -1; at = out.indexOf(from, at + 1)) out.write(to, at, 'latin1');
  return out;
}

/** Rewrites the uncompressed size an entry declares, in its local and central headers. */
function declareSize(buffer: Buffer, name: string, size: number): Buffer {
  const out = Buffer.from(buffer);
  for (let at = 0; at < out.length - 4; at++) {
    const signature = out.readUInt32LE(at);
    if (
      signature === 0x04034b50 &&
      out.toString('latin1', at + 30, at + 30 + out.readUInt16LE(at + 26)) === name
    )
      out.writeUInt32LE(size, at + 22);
    if (
      signature === 0x02014b50 &&
      out.toString('latin1', at + 46, at + 46 + out.readUInt16LE(at + 28)) === name
    )
      out.writeUInt32LE(size, at + 24);
  }
  return out;
}

function save(buffer: Buffer, name = 'theme.vsix'): string {
  const file = path.join(dir, name);
  writeFileSync(file, buffer);
  return file;
}

const archive = async (entries: Entries) => save(await zip(entries));

/** The entries the reader inflated so far. */
function spyOnReads(): () => string[] {
  const spy = vi.spyOn(yauzl.ZipFile.prototype, 'openReadStream');
  return () => spy.mock.calls.map(([entry]) => entry.fileName);
}

const invalid = (reason: string) => ({ code: 'THEME_INVALID', data: { reason } });

describe('listVsixThemes', () => {
  it('lists the themes in contributes.themes', async () => {
    const file = await archive(validEntries());
    expect(await listVsixThemes(file)).toEqual([
      { label: 'Light+', uiTheme: 'vs', path: 'extension/themes/light_plus.json' },
    ]);
  });

  it('lists every theme of an archive with several', async () => {
    const file = await archive({
      ...validEntries(),
      'extension/package.json': manifest([DARK_PLUS, LIGHT_PLUS]),
      'extension/themes/dark_plus.json': fixture('dark_plus.json'),
      'extension/themes/dark_vs.json': fixture('dark_vs.json'),
    });
    expect((await listVsixThemes(file)).map((theme) => theme.label)).toEqual(['Dark+', 'Light+']);
  });

  it('reads only extension/package.json', async () => {
    const read = spyOnReads();
    await listVsixThemes(await archive(validEntries()));
    expect(read()).toEqual(['extension/package.json']);
  });

  it('rejects an archive without themes with noThemes', async () => {
    const file = await archive({ ...validEntries(), 'extension/package.json': '{"name": "x"}' });
    await expect(listVsixThemes(file)).rejects.toMatchObject(invalid('noThemes'));
    const empty = await archive({ ...validEntries(), 'extension/package.json': manifest([]) });
    await expect(listVsixThemes(empty)).rejects.toMatchObject(invalid('noThemes'));
  });

  it('rejects an archive without a package.json, or a file that is no zip, with notATheme', async () => {
    const entries = validEntries();
    delete entries['extension/package.json'];
    await expect(listVsixThemes(await archive(entries))).rejects.toMatchObject(invalid('notATheme'));
    await expect(listVsixThemes(save(Buffer.from('not a zip at all')))).rejects.toMatchObject(
      invalid('notATheme'),
    );
  });

  it('rejects an archive over 20 MB before opening it', async () => {
    const file = save(Buffer.alloc(VSIX_LIMITS.archiveBytes + 1));
    await expect(listVsixThemes(file)).rejects.toMatchObject(invalid('tooLarge'));
  });

  it('rejects more than 2,000 entries before reading any', async () => {
    const entries = validEntries();
    for (let i = 0; i < VSIX_LIMITS.entries; i++) entries[`extension/f${i}.txt`] = '';
    const read = spyOnReads();
    await expect(listVsixThemes(await archive(entries))).rejects.toMatchObject(invalid('tooManyEntries'));
    expect(read()).toEqual([]);
  });

  it('rejects an entry that declares more than 1 MB without inflating it', async () => {
    const big = ' '.repeat(VSIX_LIMITS.entryBytes + 1);
    const file = await archive({
      ...validEntries(),
      'extension/package.json': `${manifest([LIGHT_PLUS])}${big}`,
    });
    const read = spyOnReads();
    await expect(listVsixThemes(file)).rejects.toMatchObject(invalid('tooLarge'));
    expect(read()).toEqual([]);
  });

  it('rejects an entry whose declared size lies, once it inflates past it', async () => {
    const big = ' '.repeat(2 * VSIX_LIMITS.entryBytes);
    const zipped = await zip({
      ...validEntries(),
      'extension/package.json': `${manifest([LIGHT_PLUS])}${big}`,
    });
    const file = save(declareSize(zipped, 'extension/package.json', 100));
    await expect(listVsixThemes(file)).rejects.toMatchObject(invalid('tooLarge'));
  });

  it.each([
    ['a parent folder', 'zz/evil.json', '../evil.json'],
    ['a parent folder inside extension/', 'extension/qq/qq/x.json', 'extension/../../x.json'],
    ['an absolute path', '@etc/evil.json', '/etc/evil.json'],
    ['a backslash', 'extension@evil.json', 'extension\\evil.json'],
  ])('rejects an entry name with %s', async (_what, placeholder, hostile) => {
    const zipped = await zip({ ...validEntries(), [placeholder]: '{}' });
    const read = spyOnReads();
    await expect(listVsixThemes(save(patch(zipped, placeholder, hostile)))).rejects.toMatchObject(
      invalid('unsafeEntry'),
    );
    expect(read()).toEqual([]);
  });

  it('rejects an entry outside extension/', async () => {
    const file = await archive({ ...validEntries(), 'other/evil.json': '{}' });
    await expect(listVsixThemes(file)).rejects.toMatchObject(invalid('unsafeEntry'));
  });

  it('rejects two entries with the same name', async () => {
    const zipped = await zip({ ...validEntries(), 'extension/package.jsoX': '{}' });
    const file = save(patch(zipped, 'extension/package.jsoX', 'extension/package.json'));
    await expect(listVsixThemes(file)).rejects.toMatchObject(invalid('unsafeEntry'));
  });

  it.each(['extension/inner.zip', 'extension/deps/other.VSIX', 'extension/lib/tool.jar'])(
    'rejects a nested archive (%s)',
    async (name) => {
      const file = await archive({ ...validEntries(), [name]: 'PK' });
      await expect(listVsixThemes(file)).rejects.toMatchObject(invalid('nestedArchive'));
    },
  );

  it.each(['../outside.json', './../../outside.json', '/etc/passwd'])(
    'rejects a listed theme outside extension/ (%s)',
    async (themePath) => {
      const file = await archive({
        ...validEntries(),
        'extension/package.json': manifest([{ ...LIGHT_PLUS, path: themePath }]),
      });
      await expect(listVsixThemes(file)).rejects.toMatchObject(invalid('unsafeEntry'));
    },
  );
});

describe('readVsixTheme', () => {
  const only = async (file: string): Promise<VsixTheme> => {
    const [theme] = await listVsixThemes(file);
    if (theme === undefined) throw new Error('no theme');
    return theme;
  };

  it('merges an include from the same archive under the theme', async () => {
    const file = await archive(validEntries());
    const theme = await readVsixTheme(file, await only(file));
    expect(theme.name).toBe('Light+');
    expect(theme.type).toBe('light');
    expect(theme.include).toBeUndefined();
    expect(theme.colors?.['editor.background']).toBe('#FFFFFF');
    expect(theme.tokenColors?.length).toBe(49 + 15);
  });

  it('reads only package.json, the theme and what it includes', async () => {
    const file = await archive(validEntries());
    const theme = await only(file);
    const read = spyOnReads();
    await readVsixTheme(file, theme);
    expect(read().sort()).toEqual([
      'extension/package.json',
      'extension/themes/light_plus.json',
      'extension/themes/light_vs.json',
    ]);
  });

  it('reads no entry that package.json does not list as a theme', async () => {
    const file = await archive(validEntries());
    const read = spyOnReads();
    await expect(
      readVsixTheme(file, { label: 'Readme', uiTheme: 'vs', path: 'extension/README.md' }),
    ).rejects.toMatchObject(invalid('notATheme'));
    expect(read()).toEqual(['extension/package.json']);
  });

  it('takes the type from uiTheme', async () => {
    const entries = {
      ...validEntries(),
      'extension/package.json': manifest([
        { label: 'A', uiTheme: 'vs-dark', path: './a.json' },
        { label: 'B', uiTheme: 'hc-black', path: './a.json' },
        { label: 'C', uiTheme: 'hc-light', path: './a.json' },
      ]),
      'extension/a.json': '{ "colors": {} }',
    };
    const file = await archive(entries);
    const types = [];
    for (const theme of await listVsixThemes(file)) types.push((await readVsixTheme(file, theme)).type);
    expect(types).toEqual(['dark', 'hc', 'hcLight']);
  });

  it('rejects an include outside extension/', async () => {
    const file = await archive({
      ...validEntries(),
      'extension/themes/light_plus.json': '{ "include": "../../outside.json" }',
    });
    await expect(readVsixTheme(file, await only(file))).rejects.toMatchObject(invalid('unsafeEntry'));
  });

  it('stops following includes that loop', async () => {
    const file = await archive({
      ...validEntries(),
      'extension/themes/light_plus.json': '{ "include": "./b.json", "colors": { "a": "#000000" } }',
      'extension/themes/b.json': '{ "include": "./light_plus.json", "colors": { "b": "#111111" } }',
    });
    const listed = await only(file);
    const read = spyOnReads();
    const theme = await readVsixTheme(file, listed);
    expect(theme.colors).toEqual({ a: '#000000', b: '#111111' });
    expect(read()).toEqual([
      'extension/package.json',
      'extension/themes/light_plus.json',
      'extension/themes/b.json',
    ]);
  });

  it('follows at most five includes', async () => {
    const chain: Entries = {};
    for (let i = 0; i < 8; i++)
      chain[`extension/themes/t${i}.json`] =
        `{ "include": "./t${i + 1}.json", "colors": { "c${i}": "#000000" } }`;
    const file = await archive({
      ...validEntries(),
      ...chain,
      'extension/package.json': manifest([{ ...LIGHT_PLUS, path: './themes/t0.json' }]),
    });
    const theme = await readVsixTheme(file, await only(file));
    expect(Object.keys(theme.colors ?? {}).sort()).toEqual(['c0', 'c1', 'c2', 'c3', 'c4', 'c5']);
  });

  it('rejects a theme file that is not JSON with syntax and its line', async () => {
    const file = await archive({
      ...validEntries(),
      'extension/themes/light_plus.json': '{\n  "a": oops\n}',
    });
    await expect(readVsixTheme(file, await only(file))).rejects.toMatchObject({
      code: 'THEME_INVALID',
      data: { reason: 'syntax', line: 2 },
    });
  });

  it('writes nothing next to the archive', async () => {
    const file = await archive(validEntries());
    await readVsixTheme(file, await only(file));
    expect(readdirSync(dir)).toEqual(['theme.vsix']);
  });
});

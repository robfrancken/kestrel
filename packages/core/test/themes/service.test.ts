import { execFileSync } from 'node:child_process';
import {
  existsSync,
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

import {
  BUILTIN_THEME_IDS,
  ENV_TOKENS,
  THEME_FILE_MAX_BYTES,
  UI_TOKENS,
  type ThemeFile,
} from '@suite/contracts';
import { BUILTIN_THEMES } from '@suite/ui-kit/themes';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { CoreServices } from '../../src/services';
import { serializeThemeFile } from '../../src/themes/files';
import { createThemesService, registerThemes, themesOf, type ThemesService } from '../../src/themes/service';
import { recordingEvents, recordingLogger } from '../runtime/fakes';

// Theming design §5 and §10: custom theme files in <dataFolder>/themes/, on a real temp folder with recorded events.

let root: string;
let dir: string;
let events: ReturnType<typeof recordingEvents>;
let logger: ReturnType<typeof recordingLogger>;
let service: ThemesService;

const midnight: ThemeFile = {
  version: 1,
  name: 'Midnight',
  kind: 'dark',
  extends: 'nord',
  tokens: { primary: '#88c0d0' },
};

const put = (stem: string, content: ThemeFile | string): void =>
  writeFileSync(
    path.join(dir, `${stem}.json`),
    typeof content === 'string' ? content : serializeThemeFile(content),
  );

const changes = () => events.of('themes.changed').map((e) => e.payload);

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-themes-')));
  dir = path.join(root, 'themes');
  mkdirSync(dir);
  events = recordingEvents();
  logger = recordingLogger();
  service = createThemesService({
    paths: { dataDir: root, tempDir: path.join(root, 'tmp'), logsDir: path.join(root, 'logs') },
    logger,
    events,
  });
});
afterEach(() => {
  service.close();
  rmSync(root, { recursive: true, force: true });
});

describe('list', () => {
  it('lists the built-ins in order, then custom themes by name', async () => {
    put('zz', { ...midnight, name: 'Alpha' });
    put('aa', { ...midnight, name: 'Zulu', kind: 'light', extends: undefined });
    const list = await service.list();
    expect(list.slice(0, BUILTIN_THEME_IDS.length)).toEqual(
      BUILTIN_THEME_IDS.map((id) => ({
        id,
        name: BUILTIN_THEMES[id].name,
        kind: BUILTIN_THEMES[id].kind,
        source: 'builtin',
        problems: 0,
      })),
    );
    expect(list.slice(BUILTIN_THEME_IDS.length)).toEqual([
      { id: 'custom:zz', name: 'Alpha', kind: 'dark', source: 'custom', problems: 0 },
      {
        id: 'custom:aa',
        name: 'Zulu',
        kind: 'light',
        source: 'custom',
        problems: expect.any(Number) as number,
      },
    ]);
  });

  it('lists only built-ins when there is no themes folder', async () => {
    rmSync(dir, { recursive: true });
    expect((await service.list()).map((s) => s.id)).toEqual([...BUILTIN_THEME_IDS]);
  });

  it('skips a file over the size limit without reading it, and logs its name', async () => {
    put('huge', `{"version":1,"name":"Huge","kind":"dark","pad":"${'x'.repeat(300 * 1024)}"}`);
    expect((await service.list()).map((s) => s.id)).not.toContain('custom:huge');
    expect(logger.lines.some((line) => line.includes('huge'))).toBe(true);
  });

  it('leaves out a file that never parsed, logging its name but not its content', async () => {
    put('broken', '{ "version": 1, "name": "Hunter2-secret", oops }');
    expect((await service.list()).map((s) => s.id)).not.toContain('custom:broken');
    await expect(service.get('custom:broken')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(logger.lines.some((line) => line.includes('broken'))).toBe(true);
    expect(logger.lines.join('\n')).not.toContain('Hunter2');
  });

  it('leaves out a symlink to a file outside the folder', async ({ skip }) => {
    const secret = path.join(root, 'config');
    writeFileSync(secret, serializeThemeFile(midnight));
    try {
      symlinkSync(secret, path.join(dir, 'evil.json'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') skip('symlinks need a privilege here');
      throw error;
    }
    expect((await service.list()).map((s) => s.id)).not.toContain('custom:evil');
    await expect(service.get('custom:evil')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('a hostile file', () => {
  it('does not stop the other themes from loading', async () => {
    put('deep', '['.repeat(100_000));
    put('midnight', midnight);
    expect((await service.list()).map((s) => s.id)).toContain('custom:midnight');
    expect((await service.get('custom:midnight')).theme.name).toBe('Midnight');
  });

  it('is not read when it is not a regular file', async ({ skip }) => {
    if (process.platform === 'win32') skip('no FIFOs on Windows');
    execFileSync('mkfifo', [path.join(dir, 'pipe.json')]);
    await service.list();
    expect(await service.refresh('pipe')).toBeNull();
    expect((await service.list()).map((s) => s.id)).not.toContain('custom:pipe');
  });

  it('leaves the folder to be read again after a scan that failed', async () => {
    rmSync(dir, { recursive: true });
    writeFileSync(dir, 'not a folder');
    expect((await service.list()).map((s) => s.id)).toEqual([...BUILTIN_THEME_IDS]);
    rmSync(dir);
    mkdirSync(dir);
    put('midnight', midnight);
    expect((await service.list()).map((s) => s.id)).toContain('custom:midnight');
  });
});

describe('get', () => {
  it('returns a built-in with no problems', async () => {
    expect(await service.get('nord')).toEqual({ theme: BUILTIN_THEMES.nord, problems: [] });
  });

  it('fills a custom theme from the built-in it extends', async () => {
    put('midnight', midnight);
    const { theme, problems } = await service.get('custom:midnight');
    expect(problems).toEqual([]);
    expect(theme).toMatchObject({ id: 'custom:midnight', name: 'Midnight', kind: 'dark' });
    expect(theme.tokens.primary).toBe('#88c0d0');
    expect(theme.tokens.background).toBe(BUILTIN_THEMES.nord.tokens.background);
    expect(theme.editor).toEqual(BUILTIN_THEMES.nord.editor);
  });

  it('fills the design-language tokens a file does not set from its base', async () => {
    put('midnight', midnight);
    const { theme } = await service.get('custom:midnight');
    expect(Object.keys(theme.tokens)).toEqual([...UI_TOKENS]);
    expect(Object.keys(theme.env)).toEqual([...ENV_TOKENS]);
    expect(theme.tokens['accent-soft']).toBe(BUILTIN_THEMES.nord.tokens['accent-soft']);
    expect(theme.env['production-border']).toBe(BUILTIN_THEMES.nord.env['production-border']);
  });

  it('reads a retired base id as its Graphite twin', async () => {
    put('old', { version: 1, name: 'Old', kind: 'dark', extends: 'dark', tokens: { primary: '#88c0d0' } });
    const { theme, problems } = await service.get('custom:old');
    expect(problems.map((p) => p.code)).not.toContain('unknownBase');
    expect(theme.tokens.background).toBe(BUILTIN_THEMES.graphite.tokens.background);
  });

  it('extends the default for its kind without extends', async () => {
    put('plain', { version: 1, name: 'Plain', kind: 'light' });
    expect((await service.get('custom:plain')).theme.tokens).toEqual(BUILTIN_THEMES['graphite-light'].tokens);
  });

  it('rejects an unknown custom theme with NOT_FOUND', async () => {
    await expect(service.get('custom:nothing')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('replaces production colours that are not red with the base theme’s, and says so', async () => {
    put('blue', { ...midnight, env: { production: '#2563eb' } });
    const { theme, problems } = await service.get('custom:blue');
    expect(theme.env.production).toBe(BUILTIN_THEMES.nord.env.production);
    expect(problems).toContainEqual(expect.objectContaining({ code: 'envHue', replaced: true }));
    expect((await service.list()).find((s) => s.id === 'custom:blue')?.problems).toBe(problems.length);
  });
});

describe('a file that stops parsing', () => {
  it('keeps its last good version with a syntax problem naming the line', async () => {
    put('midnight', midnight);
    await service.list();
    put('midnight', '{\n  "version": 1,\n  "name": "Midnight",\n  oops\n}\n');
    expect(await service.refresh('midnight')).toBe('changed');
    const { theme, problems } = await service.get('custom:midnight');
    expect(theme.tokens.primary).toBe('#88c0d0');
    expect(problems).toEqual([
      { code: 'syntax', key: '', against: null, ratio: null, required: null, line: 4, replaced: false },
    ]);
    expect((await service.list()).find((s) => s.id === 'custom:midnight')?.problems).toBe(1);
  });

  it('drops the syntax problem once it parses again', async () => {
    put('midnight', midnight);
    await service.list();
    put('midnight', '{ oops');
    await service.refresh('midnight');
    put('midnight', { ...midnight, tokens: { primary: '#8fbcbb' } });
    expect(await service.refresh('midnight')).toBe('changed');
    const { theme, problems } = await service.get('custom:midnight');
    expect(theme.tokens.primary).toBe('#8fbcbb');
    expect(problems.map((p) => p.code)).not.toContain('syntax');
  });
});

describe('refresh', () => {
  it('reports added, changed, removed, and nothing for an unchanged file', async () => {
    await service.list();
    put('midnight', midnight);
    expect(await service.refresh('midnight')).toBe('added');
    expect(await service.refresh('midnight')).toBeNull();
    put('midnight', { ...midnight, name: 'Midnight 2' });
    expect(await service.refresh('midnight')).toBe('changed');
    rmSync(path.join(dir, 'midnight.json'));
    expect(await service.refresh('midnight')).toBe('removed');
    expect(await service.refresh('midnight')).toBeNull();
  });

  it('ignores names that are not theme files', async () => {
    expect(await service.refresh('../evil')).toBeNull();
    expect(await service.refresh('.hidden')).toBeNull();
  });
});

describe('save', () => {
  it('writes the file under its slugified name and broadcasts the addition', async () => {
    const summary = await service.save(midnight, 'My Midnight', false);
    expect(summary).toEqual({
      id: 'custom:my-midnight',
      name: 'Midnight',
      kind: 'dark',
      source: 'custom',
      problems: 0,
    });
    expect(readFileSync(path.join(dir, 'my-midnight.json'), 'utf8')).toBe(serializeThemeFile(midnight));
    expect(changes()).toEqual([{ id: 'custom:my-midnight', reason: 'added' }]);
    expect((await service.list()).map((s) => s.id)).toContain('custom:my-midnight');
  });

  it('creates the themes folder when it is missing', async () => {
    rmSync(dir, { recursive: true });
    await service.save(midnight, 'midnight', false);
    expect(existsSync(path.join(dir, 'midnight.json'))).toBe(true);
  });

  it('refuses to replace an existing file without overwrite, leaving it untouched', async () => {
    put('midnight', '{ "version": 1, "name": "Mine", "kind": "dark" }');
    const before = readFileSync(path.join(dir, 'midnight.json'));
    await expect(service.save(midnight, 'midnight', false)).rejects.toMatchObject({
      code: 'THEME_EXISTS',
      data: { id: 'custom:midnight' },
    });
    expect(readFileSync(path.join(dir, 'midnight.json'))).toEqual(before);
    expect(changes()).toEqual([]);
  });

  it('replaces it with overwrite and broadcasts the change', async () => {
    put('midnight', '{ "version": 1, "name": "Mine", "kind": "dark" }');
    await service.list();
    await service.save(midnight, 'midnight', true);
    expect(readFileSync(path.join(dir, 'midnight.json'), 'utf8')).toBe(serializeThemeFile(midnight));
    expect(changes()).toEqual([{ id: 'custom:midnight', reason: 'changed' }]);
  });

  it('is not reported again when the watcher sees its own write', async () => {
    await service.save(midnight, 'midnight', false);
    expect(await service.refresh('midnight')).toBeNull();
  });

  it('rejects a file over the size limit with INVALID_INPUT and writes nothing', async () => {
    const tokens = Object.fromEntries(
      Array.from({ length: THEME_FILE_MAX_BYTES / 16 }, (_, i) => [`t${i}`, '#000000']),
    );
    await expect(service.save({ ...midnight, tokens }, 'big', false)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(existsSync(path.join(dir, 'big.json'))).toBe(false);
  });
});

describe('remove', () => {
  it('deletes the file and broadcasts the removal', async () => {
    put('midnight', midnight);
    await service.list();
    await service.remove('custom:midnight');
    expect(existsSync(path.join(dir, 'midnight.json'))).toBe(false);
    expect(changes()).toEqual([{ id: 'custom:midnight', reason: 'removed' }]);
    await expect(service.get('custom:midnight')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('rejects a theme that does not exist with NOT_FOUND', async () => {
    await expect(service.remove('custom:nothing')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('reveal', () => {
  it('creates the themes folder and returns its path', async () => {
    rmSync(dir, { recursive: true });
    expect(await service.reveal()).toEqual({ path: dir });
    expect(existsSync(dir)).toBe(true);
  });
});

describe('registerThemes', () => {
  it('finds the service registered for a core', () => {
    const services = {} as CoreServices;
    expect(() => themesOf(services)).toThrow();
    registerThemes(services, service);
    expect(themesOf(services)).toBe(service);
  });
});

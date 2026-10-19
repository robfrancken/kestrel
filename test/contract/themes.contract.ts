import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { BUILTIN_THEME_IDS, type ThemeFile } from '@suite/contracts';
import { afterAll, expect } from 'vitest';

import { contract, nextEvent } from './_harness';

// themes.* (theming design §5). Owner: T3. Each case saves what it needs; the core starts with an empty themes folder.
// The import case writes a VS Code theme to a temp file named suite-contract-vscode-dark.json, a name the mock
// recognises (its fixtures/themes.ts), since the mock reads no files.

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempFile(name: string, text: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-contract-theme-'));
  dirs.push(dir);
  const file = path.join(dir, name);
  writeFileSync(file, text);
  return file;
}

const theme: ThemeFile = {
  version: 1,
  name: 'Contract Midnight',
  kind: 'dark',
  extends: 'nord',
  tokens: { primary: '#88c0d0' },
};

const VS_CODE_DARK = JSON.stringify({
  name: 'Contract Dark',
  type: 'dark',
  colors: { 'editor.background': '#1e1e1e', 'editor.foreground': '#d4d4d4' },
  tokenColors: [{ scope: 'keyword', settings: { foreground: '#569cd6' } }],
});

contract('themes', ({ test }) => {
  test(
    'lists the built-in themes first, in order',
    async ({ core }) => {
      const list = await core.themes.list();
      expect(list.slice(0, BUILTIN_THEME_IDS.length).map((s) => [s.id, s.source])).toEqual(
        BUILTIN_THEME_IDS.map((id) => [id, 'builtin']),
      );
    },
    {},
  );

  test(
    'saves a custom theme, lists it and resolves it from its base',
    async ({ core }) => {
      const summary = await core.themes.save({ theme, fileName: 'Contract Midnight' });
      expect(summary).toEqual({
        id: 'custom:contract-midnight',
        name: 'Contract Midnight',
        kind: 'dark',
        source: 'custom',
        problems: 0,
      });
      expect(await core.themes.list()).toContainEqual(summary);
      const { theme: resolved, problems } = await core.themes.get({ id: summary.id });
      expect(problems).toEqual([]);
      expect(resolved.tokens.primary).toBe('#88c0d0');
      const nord = await core.themes.get({ id: 'nord' });
      expect(resolved.tokens.background).toBe(nord.theme.tokens.background);
    },
    {},
  );

  test(
    'refuses to replace a theme file unless asked to',
    async ({ core }) => {
      await core.themes.save({ theme, fileName: 'contract-midnight' });
      await expect(core.themes.save({ theme, fileName: 'contract-midnight' })).rejects.toMatchObject({
        code: 'THEME_EXISTS',
        data: { id: 'custom:contract-midnight' },
      });
      const renamed = { ...theme, name: 'Renamed' };
      expect(
        await core.themes.save({ theme: renamed, fileName: 'contract-midnight', overwrite: true }),
      ).toMatchObject({
        id: 'custom:contract-midnight',
        name: 'Renamed',
      });
    },
    {},
  );

  test(
    'broadcasts themes.changed to every window',
    async ({ core, openWindow }) => {
      const other = openWindow('other');
      const added = nextEvent(other, 'themes.changed');
      await core.themes.save({ theme, fileName: 'contract-midnight' });
      expect(await added).toEqual({ id: 'custom:contract-midnight', reason: 'added' });
      const removed = nextEvent(other, 'themes.changed');
      await core.themes.remove({ id: 'custom:contract-midnight' });
      expect(await removed).toEqual({ id: 'custom:contract-midnight', reason: 'removed' });
    },
    {},
  );

  test(
    'removes a custom theme, and nothing else',
    async ({ core }) => {
      await core.themes.save({ theme, fileName: 'contract-midnight' });
      await core.themes.remove({ id: 'custom:contract-midnight' });
      await expect(core.themes.get({ id: 'custom:contract-midnight' })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      await expect(core.themes.remove({ id: 'custom:contract-midnight' })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      await expect(core.themes.remove({ id: 'nord' as `custom:${string}` })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
    },
    {},
  );

  test(
    'imports a VS Code theme without saving it',
    async ({ core, target, chooseFiles }) => {
      const before = await core.themes.list();
      const file = tempFile('suite-contract-vscode-dark.json', VS_CODE_DARK);
      // The core reads only the file picked in the open dialog (ROB-99).
      if (target === 'core')
        await expect(core.themes.import({ path: file })).rejects.toMatchObject({
          code: 'INVALID_INPUT',
          data: { reason: 'notChosen' },
        });
      await chooseFiles([file], 'read');
      const result = await core.themes.import({ path: file });
      expect(result).toMatchObject({
        format: 'vscode-json',
        fileName: 'contract-dark',
        choices: [],
        picked: 0,
        file: { name: 'Contract Dark', kind: 'dark' },
        theme: { id: 'custom:contract-dark', kind: 'dark' },
      });
      expect(result.file.env).toBeUndefined();
      expect(await core.themes.list()).toEqual(before);
    },
    {},
  );

  test(
    'answers IO_ERROR for an import path that is not there',
    async ({ core, chooseFiles }) => {
      const missing = path.join(tmpdir(), 'suite-contract-no-such-theme.json');
      await chooseFiles([missing], 'read');
      await expect(core.themes.import({ path: missing })).rejects.toMatchObject({ code: 'IO_ERROR' });
    },
    {},
  );

  test(
    'reveals the themes folder',
    async ({ core }) => {
      expect((await core.themes.reveal()).path).toEqual(expect.any(String));
    },
    {},
  );
});

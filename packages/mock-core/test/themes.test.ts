import { BUILTIN_THEME_IDS, type ThemeFile } from '@suite/contracts';
import { BUILTIN_THEMES } from '@suite/ui-kit/themes';
import { describe, expect, it } from 'vitest';

import { memoryStorage, record, setup } from './helpers';

// themes.* in the mock core (theming design §5): custom themes in memory, a persisted slice, a `themes` scenario,
// and imports of a few known file names (the mock reads no files).

const midnight: ThemeFile = {
  version: 1,
  name: 'Midnight',
  kind: 'dark',
  extends: 'nord',
  tokens: { primary: '#88c0d0' },
};

describe('themes.list and themes.get', () => {
  it('lists only the built-ins without custom themes', async () => {
    const { core, close } = setup();
    expect((await core.themes.list()).map((s) => s.id)).toEqual([...BUILTIN_THEME_IDS]);
    expect(await core.themes.get({ id: 'nord' })).toEqual({ theme: BUILTIN_THEMES.nord, problems: [] });
    close();
  });

  it('starts the themes scenario with two custom themes, by name, one with problems', async () => {
    const { core, close } = setup({ scenario: 'themes' });
    const custom = (await core.themes.list()).filter((s) => s.source === 'custom');
    expect(custom.map((s) => [s.id, s.name, s.kind])).toEqual([
      ['custom:low-contrast', 'Low Contrast', 'light'],
      ['custom:midnight', 'Midnight', 'dark'],
    ]);
    expect(custom[0]?.problems).toBeGreaterThan(0);
    expect(custom[1]?.problems).toBe(0);
    close();
  });

  it('resolves a custom theme from its base and replaces unsafe environment colours', async () => {
    const { core, close } = setup({ scenario: 'themes' });
    const { theme, problems } = await core.themes.get({ id: 'custom:low-contrast' });
    expect(theme.env.production).toBe(BUILTIN_THEMES['graphite-light'].env.production);
    expect(problems).toContainEqual(expect.objectContaining({ code: 'envHue', replaced: true }));
    expect(problems).toContainEqual(expect.objectContaining({ code: 'textContrast' }));
    const night = await core.themes.get({ id: 'custom:midnight' });
    expect(night.theme.tokens.background).toBe(BUILTIN_THEMES.nord.tokens.background);
    await expect(core.themes.get({ id: 'custom:nothing' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    close();
  });
});

describe('themes.save and themes.remove', () => {
  it('saves under a slug, refuses to replace without overwrite, removes, and announces each change', async () => {
    const { core, close } = setup();
    const events = record(core, ['themes.changed']);
    expect(await core.themes.save({ theme: midnight, fileName: 'My Midnight' })).toEqual({
      id: 'custom:my-midnight',
      name: 'Midnight',
      kind: 'dark',
      source: 'custom',
      problems: 0,
    });
    await expect(core.themes.save({ theme: midnight, fileName: 'my-midnight' })).rejects.toMatchObject({
      code: 'THEME_EXISTS',
      data: { id: 'custom:my-midnight' },
    });
    await core.themes.save({
      theme: { ...midnight, name: 'Renamed' },
      fileName: 'my-midnight',
      overwrite: true,
    });
    expect((await core.themes.get({ id: 'custom:my-midnight' })).theme.name).toBe('Renamed');
    await core.themes.remove({ id: 'custom:my-midnight' });
    await expect(core.themes.remove({ id: 'custom:my-midnight' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(events.map((e) => e.payload)).toEqual([
      { id: 'custom:my-midnight', reason: 'added' },
      { id: 'custom:my-midnight', reason: 'changed' },
      { id: 'custom:my-midnight', reason: 'removed' },
    ]);
    close();
  });

  it('refuses a theme file over 256 kB', async () => {
    const { core, close } = setup();
    const tokens = Object.fromEntries(Array.from({ length: 20000 }, (_, i) => [`t${i}`, '#000000']));
    await expect(core.themes.save({ theme: { ...midnight, tokens }, fileName: 'big' })).rejects.toMatchObject(
      {
        code: 'INVALID_INPUT',
      },
    );
    close();
  });

  it('keeps custom themes across a reload', async () => {
    const storage = memoryStorage();
    const first = setup({ storage });
    await first.core.themes.save({ theme: midnight, fileName: 'midnight' });
    first.close();
    const second = setup({ storage });
    expect((await second.core.themes.list()).map((s) => s.id)).toContain('custom:midnight');
    second.close();
  });

  it('reveals a pretend folder', async () => {
    const { core, close } = setup();
    expect(await core.themes.reveal()).toEqual({ path: '/mock/themes' });
    close();
  });
});

describe('themes.import', () => {
  it('converts the contract VS Code theme without saving it', async () => {
    const { core, close } = setup();
    const result = await core.themes.import({ path: '/tmp/x/suite-contract-vscode-dark.json' });
    expect(result).toMatchObject({
      format: 'vscode-json',
      fileName: 'contract-dark',
      choices: [],
      picked: 0,
      file: { name: 'Contract Dark', kind: 'dark' },
      theme: { id: 'custom:contract-dark' },
    });
    expect((await core.themes.list()).map((s) => s.id)).toEqual([...BUILTIN_THEME_IDS]);
    close();
  });

  it('recognises a file by its name on any platform', async () => {
    const { core, close } = setup();
    const result = await core.themes.import({ path: 'C:\\Users\\dev\\Downloads\\one-light.json' });
    expect(result).toMatchObject({ format: 'vscode-json', file: { kind: 'light' } });
    close();
  });

  it('offers both themes of two-themes.vsix and converts the one picked', async () => {
    const { core, close } = setup();
    const first = await core.themes.import({ path: '/tmp/two-themes.vsix' });
    expect(first.format).toBe('vscode-vsix');
    expect(first.choices.map((c) => c.label)).toHaveLength(2);
    const second = await core.themes.import({ path: '/tmp/two-themes.vsix', pick: 1 });
    expect(second.picked).toBe(1);
    expect(second.file.name).not.toBe(first.file.name);
    await expect(core.themes.import({ path: '/tmp/two-themes.vsix', pick: 2 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    close();
  });

  it('refuses bad.vsix and answers IO_ERROR for other files', async () => {
    const { core, close } = setup();
    await expect(core.themes.import({ path: '/tmp/bad.vsix' })).rejects.toMatchObject({
      code: 'THEME_INVALID',
      data: { reason: 'unsafeEntry' },
    });
    await expect(core.themes.import({ path: '/tmp/other.json' })).rejects.toMatchObject({ code: 'IO_ERROR' });
    close();
  });
});

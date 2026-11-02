import { describe, expect, it } from 'vitest';

import { background, openDirectoryOptions, openFileOptions, saveFileOptions } from '../src/shared/validate';

// The window background (theming design §10): only '#rrggbb' reaches the main process.
describe('background', () => {
  it('accepts #rrggbb, in lower case', () => {
    expect(background('#0a0a0a')).toBe('#0a0a0a');
    expect(background('#0A0A0A')).toBe('#0a0a0a');
  });

  it.each([
    'oklch(0.1 0 0)',
    'var(--background)',
    'url(javascript:1)',
    '#fff',
    '#0a0a0aff',
    ' #0a0a0a',
    '#'.padEnd(100, 'a'),
    null,
    undefined,
    0x0a0a0a,
  ])('rejects %j', (value) => expect(() => background(value)).toThrow(TypeError));
});

// The open dialog's default folder (database 1.x §6.2): an absolute path in a form some OS uses, nothing else.
describe('openFileOptions defaultPath', () => {
  it('accepts absolute POSIX, drive-letter and UNC paths', () => {
    for (const defaultPath of [
      '/Users/dev/project/queries',
      'C:\\Users\\dev',
      'c:/Users/dev',
      '\\\\server\\share\\q',
    ])
      expect(openFileOptions({ defaultPath, multiple: true })).toEqual({ defaultPath, multiple: true });
  });

  it('refuses a non-string, empty, relative, NUL-bearing or over-long path', () => {
    for (const defaultPath of [
      42,
      null,
      '',
      'queries',
      './queries',
      '~/queries',
      'C:queries',
      '/a\0b',
      `/${'a'.repeat(4096)}`,
    ])
      expect(() => openFileOptions({ defaultPath }), String(defaultPath)).toThrow(TypeError);
  });
});

// ROB-99: a dialog with `grant` lets the core use what the user picks; only a boolean or the dialog's own purpose (ROB-121) gets through.
describe('dialog options grant', () => {
  it('passes grant through on the open, save and directory dialogs', () => {
    expect(openFileOptions({ title: 'Import', grant: true })).toEqual({ title: 'Import', grant: true });
    expect(saveFileOptions({ grant: true })).toEqual({ grant: true });
    expect(openDirectoryOptions({ grant: false })).toEqual({ grant: false });
    expect(openDirectoryOptions({})).toEqual({});
  });

  it('refuses a grant that is not a boolean or a purpose', () => {
    for (const grant of ['yes', 1, null, { read: true }]) {
      expect(() => openFileOptions({ grant }), JSON.stringify(grant)).toThrow(TypeError);
      expect(() => saveFileOptions({ grant }), JSON.stringify(grant)).toThrow(TypeError);
      expect(() => openDirectoryOptions({ grant }), JSON.stringify(grant)).toThrow(TypeError);
    }
  });
});

// ROB-121: each dialog accepts the purposes it offers, and no other.
describe('dialog options grant purposes', () => {
  it("accepts each dialog's own grant values and refuses others", () => {
    for (const grant of ['import', 'database', 'key', 'plugin'])
      expect(openFileOptions({ grant })).toEqual({ grant });
    expect(saveFileOptions({ grant: 'database' })).toEqual({ grant: 'database' });
    expect(openDirectoryOptions({ grant: 'project' })).toEqual({ grant: 'project' });
    expect(openDirectoryOptions({ grant: 'sync' })).toEqual({ grant: 'sync' });
    expect(() => openFileOptions({ grant: 'project' })).toThrow(TypeError);
    expect(() => openFileOptions({ grant: 'read' })).toThrow(TypeError);
    expect(() => saveFileOptions({ grant: 'key' })).toThrow(TypeError);
    expect(() => saveFileOptions({ grant: 'import' })).toThrow(TypeError);
    expect(() => openDirectoryOptions({ grant: 'database' })).toThrow(TypeError);
    expect(() => openDirectoryOptions({ grant: 'other' })).toThrow(TypeError);
    expect(() => openFileOptions({ grant: 'sync' })).toThrow(TypeError);
    // WP 5.2 PR 5: a driver file is only ever opened, never saved or a folder.
    expect(() => saveFileOptions({ grant: 'plugin' })).toThrow(TypeError);
    expect(() => openDirectoryOptions({ grant: 'plugin' })).toThrow(TypeError);
  });
});

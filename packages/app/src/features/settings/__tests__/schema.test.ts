import { SETTING_KEYS } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { describeSetting } from '../composables/schema';

// WP 2.7 item 2: each zod kind in the settings schema maps to a control.

describe('describeSetting', () => {
  it('maps booleans to a switch', () => {
    expect(describeSetting('editor.lineNumbers')).toEqual({ kind: 'boolean' });
  });

  it('maps enums to a select with their options', () => {
    expect(describeSetting('appearance.theme')).toEqual({
      kind: 'enum',
      options: ['system', 'light', 'dark'],
    });
    expect(describeSetting('privacy.logLevel')).toEqual({
      kind: 'enum',
      options: ['error', 'warn', 'info', 'debug'],
    });
  });

  it('maps numbers to a number input with their range', () => {
    expect(describeSetting('appearance.uiFontSize')).toEqual({
      kind: 'number',
      min: 11,
      max: 16,
      integer: true,
    });
    expect(describeSetting('grid.pageSize')).toEqual({
      kind: 'number',
      min: 100,
      max: 100_000,
      integer: true,
    });
    // No upper bound in the schema: no max.
    expect(describeSetting('query.maxResultRows')).toEqual({
      kind: 'number',
      min: 0,
      max: null,
      integer: true,
    });
  });

  it('maps strings to an input and string records to a key/value editor', () => {
    expect(describeSetting('grid.nullText')).toEqual({ kind: 'string' });
    expect(describeSetting('transfer.toolPaths')).toEqual({ kind: 'record' });
  });

  it('maps an object of enums to one select per field', () => {
    const levels = ['off', 'confirmDestructive', 'confirmWrites', 'confirmAll', 'readOnly'];
    expect(describeSetting('safety.defaultLevels')).toEqual({
      kind: 'object',
      fields: ['local', 'development', 'testing', 'staging', 'production'].map((name) => ({
        name,
        control: { kind: 'enum', options: levels },
      })),
    });
  });

  it('describes a list of an enum as one checkbox per option', () => {
    expect(describeSetting('protection.confirmTags')).toEqual({
      kind: 'enumList',
      options: ['local', 'development', 'testing', 'staging', 'production'],
    });
  });

  it('general.language gets the language control', () => {
    expect(describeSetting('general.language')).toEqual({ kind: 'language' });
  });

  it('leaves only the theme picks, the keymap, the safety ladder, the monitor rules and the snippets library to custom editors', () => {
    expect(describeSetting('keymap.overrides')).toEqual({ kind: 'custom' });
    expect(SETTING_KEYS.filter((key) => describeSetting(key).kind === 'custom')).toEqual([
      'appearance.lightTheme',
      'appearance.darkTheme',
      'keymap.overrides',
      'safety.ladder',
      // Monitor applet design §4.11 (2.58.0): a rule per object, so its own editor (WP 16.7).
      'monitor.rules',
      'snippets.library',
    ]);
  });
});

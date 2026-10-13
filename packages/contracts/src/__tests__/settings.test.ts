import { describe, expect, it } from 'vitest';

import {
  SuiteErrorException,
  SETTING_KEYS,
  SettingsSchema,
  defaultSettings,
  parseSettingValue,
} from '../index';

describe('settings (spec 02 §11)', () => {
  it('defaults every key as the spec table says', () => {
    expect(defaultSettings()).toEqual({
      'appearance.theme': 'system',
      'appearance.lightTheme': 'light',
      'appearance.darkTheme': 'dark',
      'appearance.density': 'compact',
      'appearance.uiFontSize': 13,
      'startup.restoreTabs': true,
      'updates.autoCheck': true,
      'updates.channel': 'stable',
      'editor.fontFamily': '',
      'editor.fontSize': 13,
      'editor.tabSize': 2,
      'editor.lineNumbers': true,
      'editor.wordWrap': false,
      'editor.autocomplete': true,
      'editor.formatKeywordCase': 'upper',
      'grid.fontFamily': '',
      'grid.fontSize': 12,
      'grid.nullText': 'NULL',
      'grid.pageSize': 1000,
      'grid.rowNumbers': true,
      'grid.alternateRows': true,
      'query.maxResultRows': 1_000_000,
      'query.stopOnError': true,
      'query.statementTimeoutSeconds': 0,
      'query.confirmCloseWithTransaction': true,
      'history.maxEntries': 100_000,
      'history.retentionDays': 180,
      'connections.connectTimeoutSeconds': 15,
      'connections.sshKeepaliveSeconds': 15,
      'connections.maxSessions': 8,
      'safety.defaultLevels': {
        local: 'confirmDestructive',
        development: 'confirmDestructive',
        testing: 'confirmDestructive',
        staging: 'confirmWrites',
        production: 'confirmWrites',
      },
      'safety.typedConfirmationForProduction': true,
      'transfer.toolPaths': {},
      'keymap.overrides': {},
      'privacy.logLevel': 'info',
      'protection.confirmTags': ['production'],
      'labs.projects': false,
      'code.timeoutSeconds': 30,
      'code.phpBinary': '',
    });
    expect(SETTING_KEYS).toHaveLength(39);
  });

  it('returns a fresh object every time', () => {
    const first = defaultSettings();
    first['safety.defaultLevels'].production = 'off';
    first['transfer.toolPaths']['pg_dump'] = '/x';
    expect(defaultSettings()['safety.defaultLevels'].production).toBe('confirmWrites');
    expect(defaultSettings()['transfer.toolPaths']).toEqual({});
  });

  it('validates one setting at a time', () => {
    expect(parseSettingValue('editor.fontSize', 18)).toBe(18);
    expect(
      parseSettingValue('keymap.overrides', { 'query.run': { mac: 'Mod+Enter' }, 'app.newWindow': null }),
    ).toEqual({
      'query.run': { mac: 'Mod+Enter' },
      'app.newWindow': null,
    });
    expect(() => parseSettingValue('editor.fontSize', 30)).toThrow(SuiteErrorException);
    expect(() => parseSettingValue('appearance.theme', 'sepia')).toThrow(/appearance\.theme/);
  });

  // Spec 02 §11 types both as a plain `number`; every other "unlimited / none" key allows 0, so the schema must
  // not be what forbids a privacy-conscious 0 (WP 1.7 decides what 0 means for pruning).
  it('allows 0 ("unlimited"/"forever") for the history keys', () => {
    expect(parseSettingValue('history.maxEntries', 0)).toBe(0);
    expect(parseSettingValue('history.retentionDays', 0)).toBe(0);
    expect(() => parseSettingValue('history.maxEntries', -1)).toThrow(SuiteErrorException);
    expect(() => parseSettingValue('history.retentionDays', -1)).toThrow(SuiteErrorException);
  });

  it('loads settings saved before the Projects keys existed, with their defaults', () => {
    const saved = { 'appearance.theme': 'dark', 'grid.nullText': '∅' };
    const settings = SettingsSchema.parse(saved);
    expect(settings['protection.confirmTags']).toEqual(['production']);
    expect(settings['labs.projects']).toBe(false);
    expect(parseSettingValue('protection.confirmTags', ['staging', 'production'])).toEqual([
      'staging',
      'production',
    ]);
    expect(() => parseSettingValue('protection.confirmTags', ['prod'])).toThrow(SuiteErrorException);
  });

  it('loads settings saved before the code keys existed, with their defaults (run-code design §5)', () => {
    const settings = SettingsSchema.parse({ 'appearance.theme': 'dark', 'labs.projects': true });
    expect(settings['code.timeoutSeconds']).toBe(30);
    expect(settings['code.phpBinary']).toBe('');
  });

  it('bounds the code timeout to 1–3600 seconds', () => {
    expect(parseSettingValue('code.timeoutSeconds', 1)).toBe(1);
    expect(parseSettingValue('code.timeoutSeconds', 3600)).toBe(3600);
    for (const value of [0, 3601, 1.5])
      expect(() => parseSettingValue('code.timeoutSeconds', value)).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
    expect(parseSettingValue('code.phpBinary', '/opt/homebrew/bin/php')).toBe('/opt/homebrew/bin/php');
  });

  it('fills defaults for missing theme keys (theming design §3)', () => {
    const settings = SettingsSchema.parse({ 'appearance.theme': 'dark' });
    expect(settings['appearance.lightTheme']).toBe('light');
    expect(settings['appearance.darkTheme']).toBe('dark');
  });

  it('validates theme ids', () => {
    expect(parseSettingValue('appearance.darkTheme', 'nord')).toBe('nord');
    expect(parseSettingValue('appearance.lightTheme', 'custom:Midnight')).toBe('custom:Midnight');
    for (const value of ['custom:../x', 'purple', 'custom:a/b'])
      expect(() => parseSettingValue('appearance.darkTheme', value)).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
  });
});

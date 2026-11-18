import { describe, expect, it } from 'vitest';

import { PSEUDO_LANGUAGES, SHIPPED_LANGUAGES, isRtlLanguage, resolveLanguage } from '../index';

// WP 5.22 plan §3.1 (2.43.0, 02 §5.at): which interface language the renderer and the main process show, each on
// its own.
describe('resolveLanguage (WP 5.22 §3.1)', () => {
  it('system picks the first preferred language available: fr-CA, de with en, de gives de', () => {
    expect(resolveLanguage('system', ['fr-CA', 'de'], ['en', 'de'])).toBe('de');
  });

  it('a region falls back to its language: de-AT gives de', () => {
    expect(resolveLanguage('system', ['de-AT'], ['en', 'de'])).toBe('de');
  });

  it('the script decides: zh-TW gives zh-Hant and zh-CN gives zh-Hans', () => {
    const available = ['en', 'zh-Hans', 'zh-Hant'];
    expect(resolveLanguage('system', ['zh-TW'], available)).toBe('zh-Hant');
    expect(resolveLanguage('system', ['zh-CN'], available)).toBe('zh-Hans');
    expect(resolveLanguage('system', ['zh-TW'], ['en', 'zh-Hans'])).toBe('en');
  });

  it('an exact region wins: pt-PT with pt-BR, pt-PT gives pt-PT', () => {
    expect(resolveLanguage('system', ['pt-PT'], ['en', 'pt-BR', 'pt-PT'])).toBe('pt-PT');
  });

  it('without it, the default region: pt-PT with pt-BR gives pt-BR', () => {
    expect(resolveLanguage('system', ['pt-PT'], ['en', 'pt-BR'])).toBe('pt-BR');
    expect(resolveLanguage('system', ['pt-AO'], ['en', 'pt-PT', 'pt-BR'])).toBe('pt-BR');
    expect(resolveLanguage('system', ['zh-MO'], ['en', 'zh-HK', 'zh-TW'])).toBe('zh-TW');
  });

  it('a setting that is available wins over the system', () => {
    expect(resolveLanguage('de', ['fr-FR', 'en-US'], ['en', 'de', 'fr'])).toBe('de');
    expect(resolveLanguage('pt-br', ['en-US'], ['en', 'pt-BR'])).toBe('pt-BR');
  });

  it('a setting that is not available falls back to the system, then en', () => {
    expect(resolveLanguage('de-CH', ['fr-FR'], ['en', 'fr'])).toBe('fr');
    expect(resolveLanguage('zz', ['ja'], ['en', 'de'])).toBe('en');
    expect(resolveLanguage('en-XA', ['de'], [...SHIPPED_LANGUAGES, 'de'])).toBe('de');
  });

  it('a pseudo-language is chosen only by the setting, never by the system', () => {
    const available = ['en', ...PSEUDO_LANGUAGES];
    expect(resolveLanguage('system', ['ar-EG', 'en-XA'], available)).toBe('en');
    expect(resolveLanguage('ar-XB', ['en-US'], available)).toBe('ar-XB');
  });

  it('malformed preferred tags are skipped, never thrown: "", "x", "@@"', () => {
    expect(resolveLanguage('system', ['', 'x', '@@', 'de'], ['en', 'de'])).toBe('de');
    expect(resolveLanguage('system', ['de'], ['', 'x', 'de'])).toBe('de');
  });

  it('nothing matches gives en', () => {
    expect(resolveLanguage('system', ['ja-JP', 'ko'], ['en', 'de'])).toBe('en');
    expect(resolveLanguage('system', [], ['en', 'de'])).toBe('en');
  });

  it('a release ships English first', () => {
    expect(SHIPPED_LANGUAGES[0]).toBe('en');
  });
});

describe('isRtlLanguage (WP 5.22 §3.1)', () => {
  it('isRtlLanguage: ar, fa-IR, he, ur-PK and ar-XB are; en, en-XA, de and ja are not', () => {
    for (const tag of ['ar', 'fa-IR', 'he', 'ur-PK', 'ar-XB', 'ps', 'ckb', 'dv', 'yi', 'sd', 'ug', 'iw']) {
      expect(isRtlLanguage(tag), tag).toBe(true);
    }
    for (const tag of ['en', 'en-XA', 'de', 'ja', 'sd-Deva', 'zh-Hant'])
      expect(isRtlLanguage(tag), tag).toBe(false);
  });

  it('a malformed tag is left to right, never thrown', () => {
    for (const tag of ['', 'x', '@@']) expect(isRtlLanguage(tag), tag).toBe(false);
  });
});

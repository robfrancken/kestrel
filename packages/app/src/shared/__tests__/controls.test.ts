import { describe, expect, it } from 'vitest';

import { visibleControls } from '../controls';

// Text another session wrote (WP 5.10 plan §3): bidi and other control characters shown as escapes, so they can't
// reorder or hide what the confirmation says.

describe('visibleControls', () => {
  it('shows bidi overrides, isolates and marks as escapes', () => {
    expect(visibleControls('a\u202Eb')).toBe('a\\u{202E}b');
    expect(visibleControls('\u2066x\u2069')).toBe('\\u{2066}x\\u{2069}');
    expect(visibleControls('\u200F\u061C')).toBe('\\u{200F}\\u{061C}');
  });

  it('shows C0, DEL and C1 controls, but keeps tabs and line breaks', () => {
    expect(visibleControls('a\u0000b\u007Fc\u009Bd')).toBe('a\\u{0000}b\\u{007F}c\\u{009B}d');
    expect(visibleControls('SELECT 1\n\tFROM x\r\n')).toBe('SELECT 1\n\tFROM x\r\n');
  });

  // UI clarity follow-ups from #535: zero-width characters hide inside a name that looks the same as another.
  it('always shows the word joiner and the byte order mark as escapes', () => {
    expect(visibleControls('a\u2060b\uFEFF')).toBe('a\\u{2060}b\\u{FEFF}');
    expect(visibleControls('\u0645\u2060\u0646')).toBe('\u0645\\u{2060}\u0646');
  });

  it('shows zero-width spaces and joiners inside Latin, Greek or Cyrillic text', () => {
    expect(visibleControls('ad\u200Dmin')).toBe('ad\\u{200D}min');
    expect(visibleControls('a\u200Bb\u200Cc')).toBe('a\\u{200B}b\\u{200C}c');
    expect(visibleControls('\u03B1\u200D\u03B2 \u0430\u200C\u0431')).toBe('\u03B1\\u{200D}\u03B2 \u0430\\u{200C}\u0431');
    // A combining accent doesn't make Latin text another script.
    expect(visibleControls('e\u0301\u200Dx')).toBe('e\u0301\\u{200D}x');
  });

  it('shows them leading, trailing, doubled, next to whitespace or between scripts', () => {
    expect(visibleControls('\u200D\u0645\u0646\u200C')).toBe('\\u{200D}\u0645\u0646\\u{200C}');
    expect(visibleControls('\u0645\u200C\u200C\u0646')).toBe('\u0645\\u{200C}\\u{200C}\u0646');
    expect(visibleControls('\u0645 \u200C\u0646')).toBe('\u0645 \\u{200C}\u0646');
    expect(visibleControls('a\u200C\u0646')).toBe('a\\u{200C}\u0646');
    expect(visibleControls('\u{1F468}\u200Da')).toBe('\u{1F468}\\u{200D}a');
  });

  it('keeps the joiners real text uses: emoji sequences, Persian, Devanagari and Thai', () => {
    const kept = [
      '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}', // family
      '\u{1F3F3}\uFE0F\u200D\u{1F308}', // rainbow flag
      '\u{1F469}\u{1F3FD}\u200D\u{1F4BB}', // technologist with a skin tone
      '\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645', // Persian, with a non-joiner
      '\u0915\u094D\u200D\u0937', // Devanagari half-form
      '\u0E2A\u0E27\u0E31\u0E2A\u0E14\u0E35\u200B\u0E04\u0E23\u0E31\u0E1A', // Thai, a zero-width space between words
    ];
    for (const text of kept) expect(visibleControls(text)).toBe(text);
  });

  it('leaves ordinary text, emoji and other scripts as they are', () => {
    const text = 'SELECT \'é表🦄\' FROM "Weird name"';
    expect(visibleControls(text)).toBe(text);
  });
});

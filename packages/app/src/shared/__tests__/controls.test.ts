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
  it('shows zero-width spaces, joiners, the word joiner and the byte order mark as escapes', () => {
    expect(visibleControls('a\u200Bb\u200Cc\u200Dd\u2060e\uFEFF')).toBe(
      'a\\u{200B}b\\u{200C}c\\u{200D}d\\u{2060}e\\u{FEFF}',
    );
  });

  it('leaves ordinary text, emoji and other scripts as they are', () => {
    const text = 'SELECT \'é表🦄\' FROM "Weird name"';
    expect(visibleControls(text)).toBe(text);
  });
});

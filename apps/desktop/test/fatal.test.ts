import { afterEach, describe, expect, it, vi } from 'vitest';

import { fatalPageHtml } from '../src/main/fatal';
import { setLanguage } from '../src/main/strings';

// WP 5.22 §3.4: the fatal screen is written in the interface language, so its html names that language and, for a
// right-to-left one, the direction.

vi.mock('electron', () => ({ app: {}, BrowserWindow: class {}, clipboard: {} }));

const info = { crashes: 4, lastExitCode: 1 };
const htmlTag = (page: string): string => /<html[^>]*>/.exec(page)?.[0] ?? '';

describe('fatalPageHtml', () => {
  afterEach(() => setLanguage('en'));

  it('names the language the main process shows, left to right', () => {
    expect(htmlTag(fatalPageHtml(info, false))).toBe('<html lang="en" dir="ltr">');
    setLanguage('de');
    expect(htmlTag(fatalPageHtml(info, false))).toBe('<html lang="de" dir="ltr">');
  });

  it('a right-to-left language gets dir="rtl"', () => {
    setLanguage('ar');
    expect(htmlTag(fatalPageHtml(info, false))).toBe('<html lang="ar" dir="rtl">');
    setLanguage('he-IL');
    expect(htmlTag(fatalPageHtml(info, true))).toBe('<html lang="he-IL" dir="rtl">');
  });
});

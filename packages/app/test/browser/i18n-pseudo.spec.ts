import { expect } from '@playwright/test';
import { appletName, brand, type BrandAppletId } from '@suite/brand';

import { openApp, test, type MockApp } from './_harness';
import { SCREENS } from './a11y/screens';
import { KNOWN_RAW } from './i18n-known-raw';
import { showLanguage } from './pseudo-language';

// WP 5.22 §3.7: every main screen under en-XA, where each message from a locale file reads ⟦…⟧ with no plain ASCII
// letter outside its placeholders. A visible text with an ASCII letter and no ⟦ didn't come from a locale file: it
// is hard-coded, unless it shows data. KNOWN_RAW (i18n-known-raw.ts) lists what the first scan found; it only shrinks.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

/**
 * Elements whose text is data, never the app's: from a database, a server, a file or the user, or the core's own
 * English (plan Q7). Never a selector for the app's own text.
 */
const DATA_SELECTORS = [
  // Marked by the feature as not to be translated: names, values, paths.
  '[translate="no"]',
  // Key names and shortcuts, and code: the same in every language.
  'kbd',
  'code',
  'pre',
  // Result and table cells, and column names: database values and names.
  '[role="gridcell"]',
  '[role="columnheader"]',
  '[role="rowheader"]',
  // Dates, in the system's regional format whatever the language (plan Q5).
  'time',
  '[data-testid="serverActivity.detail.fact.started"]',
  // Command ids beside their titles in the keymap: identifiers, like code.
  '[data-testid^="settings.keymap.row."] .font-mono',
  // The ER diagram's tables and columns.
  '[data-testid^="erDiagram.node."]',
  // SQL and other editor text.
  '.cm-editor',
  // The core's error text (SuiteError.message, detail and hint stay English in 5.22).
  '[data-testid="shared.errorBlock.message"]',
  '[data-testid="shared.errorBlock.detail"]',
  '[data-testid="shared.errorBlock.hint"]',
  // The explorer tree's schema and object names: a row's name has no count after it, unlike a group's label, and
  // isn't the failed row's message.
  '[data-testid="explorer.tree"] [role="treeitem"] > span.truncate:not(:has(+ .tabular-nums)):not(.text-destructive)',
];

/** Names that read the same in every language: the product's and the applets', from @suite/brand. */
const PROPER_NAMES = new Set([
  brand.name,
  ...(Object.keys(brand.applets) as BrandAppletId[]).map((id) => appletName(id)),
]);

test('KNOWN_RAW names only screens that exist', () => {
  const names = new Set(SCREENS.map((screen) => screen.name));
  expect(Object.keys(KNOWN_RAW).filter((name) => !names.has(name))).toEqual([]);
});

for (const screen of SCREENS) {
  test(`pseudo: ${screen.name}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openApp(page, app, { scenario: screen.scenario, settings: screen.settings });
    await screen.open(page);
    await showLanguage(page, 'en-XA');
    // Each text, with the test id nearest it to say where it is.
    const found = await page
      .evaluate((selectors) => {
        const texts = new Map<string, string>();
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const text = (node.textContent ?? '').trim();
          const element = node.parentElement;
          // Only ASCII letters: en-XA replaces every one, so a run of accented letters is part of a message whose ⟦
          // a highlight split into another node.
          if (!/[A-Za-z]/.test(text) || !element || element.closest('script, style, noscript, template'))
            continue;
          if ((element.textContent ?? '').includes('⟦') || element.closest(selectors)) continue;
          if (!element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
          // Each run of digits as one #, so a timing or a count reads the same on every run.
          texts.set(
            text.replace(/\d+/g, '#'),
            element.closest<HTMLElement>('[data-testid]')?.dataset['testid'] ?? 'body',
          );
        }
        return [...texts];
      }, DATA_SELECTORS.join(', '))
      .then((entries) => new Map(entries));
    const raw = [...found.keys()].filter((text) => !PROPER_NAMES.has(text)).sort();
    const known = KNOWN_RAW[screen.name] ?? [];
    test.info().annotations.push({
      type: 'raw',
      description: raw.map((text) => `${JSON.stringify(text)} in ${found.get(text)}`).join('\n'),
    });
    expect(
      raw.filter((text) => !known.includes(text)),
      'text that is not from a locale file',
    ).toEqual([]);
    expect(
      known.filter((text) => !raw.includes(text)),
      'KNOWN_RAW entries no longer found: remove them',
    ).toEqual([]);
  });
}

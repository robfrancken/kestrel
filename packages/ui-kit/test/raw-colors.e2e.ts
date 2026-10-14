import { expect, test, type Locator, type Page } from '@playwright/test';

import { toOklch } from '../src/themes';
import { startGallery, type Gallery } from './gallery-server';

// Design-language D2 (Review Focus 5): no Common* component draws a colour that doesn't come from a theme token, and
// nothing loops or pulses except progress indicators (design-language design §2.4, §7 item 5). The gallery's
// ?probe=1 theme sets every token to magenta; every element of every family, with each overlay opened in turn, must
// then compute to magenta or transparent.

let gallery: Gallery;
test.beforeAll(async () => {
  gallery = await startGallery();
});
test.afterAll(async () => {
  await gallery.close();
});

/** What isn't ours to theme, or isn't a colour leak: selector → reason. Every entry needs a reason. */
const ALLOWED: Record<string, string> = {};

/** Functional progress indicators, which keep turning except under reduced motion (spec §7 item 5): spinning icons. */
const PROGRESS = 'svg.animate-spin';

interface Found {
  where: string;
  property: string;
  value: string;
}

/**
 * Every element's colours and infinite animations, outside the allow-list. After the first scan, only elements that
 * weren't there before: an opened overlay, whether it renders in a portal or in place (toasts, navigation menus).
 */
function scan(page: Page): Promise<{ colors: Found[]; looping: string[] }> {
  return page.evaluate(
    ({ allowed, progress }) => {
      const probe = window as unknown as { probeSeen?: WeakSet<Element> };
      const seen = (probe.probeSeen ??= new WeakSet());
      const SHAPES = 'path, rect, circle, ellipse, line, polyline, polygon, text, tspan, use';
      const PROPERTIES = [
        'color',
        'background-color',
        'border-top-color',
        'border-right-color',
        'border-bottom-color',
        'border-left-color',
        'outline-color',
        'box-shadow',
      ];
      const describe = (el: Element) => {
        const section = el.closest('section[data-testid]')?.getAttribute('data-testid') ?? 'overlay';
        const slot = el.getAttribute('data-slot');
        return `${section} ${el.tagName.toLowerCase()}${slot ? `[data-slot=${slot}]` : ''}`;
      };
      const colors: { where: string; property: string; value: string }[] = [];
      const looping: string[] = [];
      for (const el of [document.body, ...document.body.querySelectorAll('*')]) {
        if (seen.has(el)) continue;
        seen.add(el);
        if (allowed.some((selector) => el.closest(selector))) continue;
        const style = getComputedStyle(el);
        // Only SVG shapes paint a fill or a stroke, and nothing inside defs, masks, patterns or markers paints itself.
        const shape =
          el.matches(SHAPES) && !el.closest('defs, clipPath, mask, pattern, marker, symbol, filter');
        for (const property of shape
          ? [...PROPERTIES, ...(el.matches('line') ? [] : ['fill']), 'stroke']
          : PROPERTIES) {
          const value = style.getPropertyValue(property);
          if (value !== 'none') colors.push({ where: describe(el), property, value });
        }
        const infinite = style.animationIterationCount.split(',').some((n) => n.trim() === 'infinite');
        if (infinite && style.animationName !== 'none' && !el.matches(progress)) looping.push(describe(el));
      }
      return { colors, looping };
    },
    { allowed: Object.keys(ALLOWED), progress: PROGRESS },
  );
}

const NUMBER = String.raw`(-?[\d.]+)(%?)`;

/** OKLCH and alpha of a computed CSS colour (rgb(), oklab(), oklch(), color(srgb …)); null if not understood. */
function oklch(value: string): { c: number; h: number; alpha: number } | null {
  const v = value.trim();
  if (v === 'transparent') return { c: 0, h: 0, alpha: 0 };
  const parts = /^([a-z]+)\((.*)\)$/.exec(v);
  if (!parts) return null;
  const [, fn = '', body = ''] = parts;
  const tokens = body
    .replace(/^srgb\s+/, '')
    .split(/[\s,/]+/)
    .filter(Boolean)
    .map((token) => {
      const m = new RegExp(`^${NUMBER}$`).exec(token);
      return m ? Number(m[1]) / (m[2] ? 100 : 1) : NaN;
    });
  const [x = NaN, y = NaN, z = NaN, alpha = 1] = tokens;
  if ([x, y, z, alpha].some(Number.isNaN)) return null;
  if (fn === 'rgb' || fn === 'rgba') {
    const { c, h } = toOklch({ r: x / 255, g: y / 255, b: z / 255, a: 1 });
    return { c, h, alpha };
  }
  if (fn === 'color' && body.startsWith('srgb')) {
    const { c, h } = toOklch({ r: x, g: y, b: z, a: 1 });
    return { c, h, alpha };
  }
  if (fn === 'oklab')
    return { c: Math.hypot(y, z), h: ((Math.atan2(z, y) * 180) / Math.PI + 360) % 360, alpha };
  if (fn === 'oklch') return { c: y, h: z, alpha };
  return null;
}

/** The probe's magenta (#d946ef, OKLCH hue 323): hue 300–345, chroma at least 0.1, any alpha. */
const isProbe = (value: string): boolean => {
  const color = oklch(value);
  if (color === null) return false;
  return color.alpha === 0 || (color.c >= 0.1 && color.h >= 300 && color.h <= 345);
};

/** The colours a computed value names: a box-shadow lists one per shadow, every other property is one colour. */
const colorsIn = ({ property, value }: Found): string[] =>
  property === 'box-shadow'
    ? (value.match(/(?:rgba?|oklab|oklch|color|lab|lch)\([^()]*\)|transparent/g) ?? [])
    : [value];

/** Opens one family's overlay, if it has one (in a portal, or in place). */
const OVERLAYS: Record<string, (section: Locator, page: Page) => Promise<void>> = {
  'alert-dialog': (s) => s.getByRole('button').first().click(),
  combobox: (s) => s.getByRole('combobox').first().click(),
  'context-menu': (s) => s.getByText('Right-click here').click({ button: 'right' }),
  dialog: (s) => s.getByRole('button').first().click(),
  drawer: (s) => s.getByRole('button').first().click(),
  'dropdown-menu': (s) => s.getByRole('button').first().click(),
  'hover-card': (s) => s.getByRole('button').first().hover(),
  menubar: (s) => s.getByRole('menuitem').first().click(),
  'navigation-menu': (s) => s.getByRole('button').first().click(),
  popover: (s) => s.getByRole('button').first().click(),
  select: (s) => s.getByRole('combobox').first().click(),
  sheet: (s) => s.getByRole('button').first().click(),
  sonner: (s) => s.getByRole('button').first().click(),
  tooltip: (s) => s.getByRole('button').first().hover(),
};

for (const kind of ['light', 'dark'] as const) {
  test(`every family draws only token colours and doesn't loop (${kind})`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.goto(`${gallery.url}?probe=1&theme=${kind === 'dark' ? 'graphite' : 'graphite-light'}`);
    await expect(page.getByTestId('gallery.ready')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'custom:probe');
    page.setDefaultTimeout(10_000); // an overlay that doesn't open fails fast

    const found = await scan(page);
    for (const [family, open] of Object.entries(OVERLAYS)) {
      await open(page.getByTestId(`gallery.${family}`), page);
      await page.waitForTimeout(800);
      const more = await scan(page);
      found.colors.push(...more.colors.map((f) => ({ ...f, where: `${family}: ${f.where}` })));
      found.looping.push(...more.looping.map((where) => `${family}: ${where}`));
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await page.mouse.move(0, 0);
      await page.waitForTimeout(300);
    }

    const leaks = [
      ...new Set(
        found.colors
          .filter((f) => !colorsIn(f).every(isProbe))
          .map((f) => `${f.where} ${f.property}: ${f.value}`),
      ),
    ];
    expect(leaks).toEqual([]);
    expect([...new Set(found.looping)]).toEqual([]);
  });
}

import type { Brand } from '@suite/brand';
import raw from '@suite/brand/brand.json' with { type: 'json' };

// The brand for the site's config. VitePress loads config.ts with Node, which needs the import attribute that
// @suite/brand's own JSON import lacks, so the config reads brand.json directly; pages and the theme run through
// Vite and can import @suite/brand itself.

export const brand: Brand = raw;

/** Replaces every `{brand}` in `text` with the brand name, like `withBrand` from @suite/brand. */
export const withBrand = (text: string): string => text.replaceAll('{brand}', brand.name);

import { appletName, brand, type BrandAppletId } from '@suite/brand';

// An applet's display name from brand.json (`appletName`), for an id that may not be one of its applets: a test's own
// applet, or one this version doesn't know. Callers choose the fallback: the id, the applet's title, a numbered name.

/** The applet's name as brand.json has it; null when brand.json doesn't list the id. */
export function brandAppletName(id: string): string | null {
  return Object.hasOwn(brand.applets, id) ? appletName(id as BrandAppletId) : null;
}

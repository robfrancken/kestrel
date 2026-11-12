import { appletName, brand, type BrandAppletId } from '@suite/brand';
import { describe, expect, it } from 'vitest';

import { brandAppletName } from '../applet-name';

// One home for "the applet's name from brand.json, if it has one" (it was copied into five places).
describe('brandAppletName', () => {
  it("is brand.json's name for every applet it lists", () => {
    for (const id of Object.keys(brand.applets) as BrandAppletId[])
      expect(brandAppletName(id)).toBe(appletName(id));
  });

  it('is null for an id brand.json does not list, an inherited property name included', () => {
    expect(brandAppletName('labs')).toBeNull();
    expect(brandAppletName('toString')).toBeNull();
    expect(brandAppletName('')).toBeNull();
  });
});

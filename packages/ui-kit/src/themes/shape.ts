import type { Settings } from '@suite/contracts';

// Design-language design §2.3 (DL4): each shape's four radius steps, as styles.css declares them on <html> (its
// `:root` and `:root[data-shape='soft']`; test/themes-css.test.ts keeps the two equal). Settings draws a preview of
// each shape whatever the current one is, so it sets these on the preview instead.

export type Shape = Settings['appearance.shape'];
export type RadiusStep = 'control' | 'item' | 'card' | 'panel';

export const SHAPE_RADII: Readonly<Record<Shape, Readonly<Record<RadiusStep, string>>>> = {
  crisp: { control: '5px', item: '6px', card: '7px', panel: '8px' },
  soft: { control: '10px', item: '12px', card: '16px', panel: '18px' },
};

/** The custom properties that draw an element and its children in `shape`, whatever <html> has. */
export function shapeVariables(shape: Shape): Record<`--suite-radius-${RadiusStep}`, string> {
  const { control, item, card, panel } = SHAPE_RADII[shape];
  return {
    '--suite-radius-control': control,
    '--suite-radius-item': item,
    '--suite-radius-card': card,
    '--suite-radius-panel': panel,
  };
}

import marks from '../assets/marks.json' with { type: 'json' };
import midnight from '../assets/midnight.json' with { type: 'json' };
import type { BrandIcon } from './index';

// The app icon, drawn from brand.json's `icon` and the art in packages/brand/assets: the refined Profile mark (a small
// falcon side-on, wings raised) in the Midnight style (brand mark decision, 2026-10-14). Pure, so the icon build
// (apps/desktop/build/render-icons.mjs), the documentation site and the tests all draw the same icon. The design
// language's ban on gradients is for the UI; the app icon is exempt.

/** The colours an icon is drawn in: its colourway and the style's shared tile bottom and light. */
export type IconColours = (typeof midnight.colours)[BrandIcon['colour']] & {
  readonly tileBottom: string;
  readonly light: string;
};

export function iconColours(icon: BrandIcon): IconColours {
  return { ...midnight.colours[icon.colour], tileBottom: midnight.tileBottom, light: midnight.light };
}

const USER_SPACE = 'gradientUnits="userSpaceOnUse" x1="25" y1="18" x2="75" y2="86"';

/**
 * The rounded tile, 100 units square: a top-lit dark tile, coloured light behind the mark, a rim highlight, and the
 * mark fading from white into the colour with its far wing in shade.
 */
function drawing(icon: BrandIcon): string[] {
  const mark = marks[icon.mark];
  const c = iconColours(icon);
  return [
    '<defs>',
    `<linearGradient id="tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c.tileTop}"/><stop offset="1" stop-color="${c.tileBottom}"/></linearGradient>`,
    `<radialGradient id="glow" cx=".5" cy=".56" r=".48"><stop offset="0" stop-color="${c.glow}" stop-opacity="${c.glowOpacity}"/><stop offset="1" stop-color="${c.glow}" stop-opacity="0"/></radialGradient>`,
    `<linearGradient id="mark" ${USER_SPACE}><stop offset="0" stop-color="${c.light}"/><stop offset=".55" stop-color="${c.mark.mid}"/><stop offset="1" stop-color="${c.mark.end}"/></linearGradient>`,
    `<linearGradient id="shade" ${USER_SPACE}><stop offset="0" stop-color="${c.shade.start}"/><stop offset="1" stop-color="${c.shade.end}"/></linearGradient>`,
    `<linearGradient id="rim" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c.light}" stop-opacity=".22"/><stop offset=".4" stop-color="${c.light}" stop-opacity="0"/></linearGradient>`,
    '</defs>',
    '<rect width="100" height="100" rx="22.5" fill="url(#tile)"/>',
    '<rect width="100" height="100" rx="22.5" fill="url(#glow)"/>',
    '<rect x=".5" y=".5" width="99" height="99" rx="22" fill="none" stroke="url(#rim)" stroke-width="1"/>',
    '<g transform="translate(50 52) scale(.94) translate(-50 -52)">',
    `<path d="${mark.main}" fill="url(#mark)"/>`,
    `<path d="${mark.shade}" fill="url(#shade)"/>`,
    '</g>',
  ];
}

const svgOpen = (size: number, viewBox: number): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${viewBox} ${viewBox}">`;

/**
 * The icon as an SVG document `size` pixels square. `tile` (default: `size`) is the width of the tile, centred on
 * the canvas: a macOS app icon is an 824 px tile on a 1024 px canvas.
 */
export function iconSvg(icon: BrandIcon, { size, tile = size }: { size: number; tile?: number }): string {
  if (tile === size) return [svgOpen(size, 100), ...drawing(icon), '</svg>'].join('\n');
  const inset = (size - tile) / 2;
  return [
    svgOpen(size, size),
    `<g transform="translate(${inset} ${inset}) scale(${tile / 100})">`,
    ...drawing(icon),
    '</g>',
    '</svg>',
  ].join('\n');
}

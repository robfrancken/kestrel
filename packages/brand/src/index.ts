import marks from '../assets/marks.json' with { type: 'json' };
import midnight from '../assets/midnight.json' with { type: 'json' };
import raw from '../brand.json' with { type: 'json' };

/**
 * Permanent applet ids: saved state, commands, settings and test ids use them. The
 * names people see come from `brand.json` and can change.
 */
export type BrandAppletId = keyof (typeof raw)['applets'];

/** An applet's user-facing identity. */
export interface AppletBrand {
  /** Display name, as in "{brand} <name>". */
  readonly name: string;
  /** What it's for, in a few words, as in "<name> · <descriptor>". */
  readonly descriptor: string;
}

/** Each icon style's colourways (packages/brand/assets); Midnight is the only style so far. */
const ICON_STYLES = { midnight: midnight.colours };

/**
 * Which app icon to draw: a mark, a style and one of that style's colourways (packages/brand/assets). The art and
 * every colourway are kept, so changing the icon's colour is a one-word edit to `brand.json`.
 */
export interface BrandIcon {
  /** The drawing: its path data in `assets/marks.json`. */
  readonly mark: keyof typeof marks;
  /** How it is drawn: `midnight` is a near-black tile with coloured light behind the mark. */
  readonly style: keyof typeof ICON_STYLES;
  /** The style's colourway, from `assets/<style>.json`. */
  readonly colour: keyof typeof midnight.colours;
}

/**
 * The GitHub App the project registers on github.com (review design §3.2, RV1). Its client ID isn't a secret; it stays
 * empty until the maintainer registers the App, and a github.com sign-in then needs an organisation's own App or a
 * token.
 */
export interface BrandGitHub {
  /** The App's client ID (Iv1.…, Iv23…), or ''. */
  readonly appClientId: string;
}

/**
 * The product's user-facing identity (suite foundation design §3.1). Edit `brand.json` to rebrand or rename an
 * applet; nothing else in the repository names the product or its applets.
 */
export interface Brand {
  /** Product name: installer, window titles, menus, About box, `{brand}` in UI text. */
  readonly name: string;
  /** OS app identity and update channel. Fixed at the first public release. */
  readonly appId: string;
  /** Executable and `.app` bundle file name. */
  readonly executableName: string;
  /** User-data folder name. Fixed at the first public release. */
  readonly dataFolder: string;
  /** Project website, for the About box and Help menu. */
  readonly website: string;
  /** Each applet's name and descriptor, keyed by its permanent id. */
  readonly applets: Readonly<Record<BrandAppletId, AppletBrand>>;
  /** The app icon; `@suite/brand/icon` draws it. */
  readonly icon: BrandIcon;
  /** The project's GitHub App. */
  readonly github: BrandGitHub;
}

const FIELDS = ['name', 'appId', 'executableName', 'dataFolder', 'website'] as const;
const APPLET_FIELDS = ['name', 'descriptor'] as const;
const APPLET_ID = /^[a-z][a-z0-9]*$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function parseApplets(value: unknown): Brand['applets'] {
  if (!isRecord(value) || Object.keys(value).length === 0) {
    throw new Error('brand.json: "applets" must be an object with at least one applet');
  }
  const applets: Record<string, AppletBrand> = {};
  for (const [id, applet] of Object.entries(value)) {
    if (!APPLET_ID.test(id)) {
      throw new Error(`brand.json: applet id "${id}" must be lowercase letters and digits`);
    }
    if (!isRecord(applet)) throw new Error(`brand.json: applet "${id}" must be an object`);
    for (const field of APPLET_FIELDS) {
      const text = applet[field];
      if (typeof text !== 'string' || text.trim() === '') {
        throw new Error(`brand.json: "applets.${id}.${field}" must be a non-empty string`);
      }
    }
    applets[id] = Object.freeze({
      name: applet['name'] as string,
      descriptor: applet['descriptor'] as string,
    });
  }
  return Object.freeze(applets);
}

/** `icon[field]` when it is one of `choices`' own keys; throws listing them otherwise. */
function oneOf<T extends object>(icon: Record<string, unknown>, field: string, choices: T): keyof T {
  const value = icon[field];
  if (typeof value === 'string' && Object.hasOwn(choices, value)) return value as keyof T;
  throw new Error(`brand.json: "icon.${field}" must be one of ${Object.keys(choices).join(', ')}`);
}

function parseIcon(value: unknown): BrandIcon {
  if (!isRecord(value)) throw new Error('brand.json: "icon" must be an object');
  const mark = oneOf(value, 'mark', marks);
  const style = oneOf(value, 'style', ICON_STYLES);
  const colour = oneOf(value, 'colour', ICON_STYLES[style]);
  return Object.freeze({ mark, style, colour });
}

function parseGitHub(value: unknown): BrandGitHub {
  if (!isRecord(value)) throw new Error('brand.json: "github" must be an object');
  const appClientId = value['appClientId'];
  if (typeof appClientId !== 'string' || !/^[A-Za-z0-9._-]{0,100}$/.test(appClientId)) {
    throw new Error(
      'brand.json: "github.appClientId" must be a GitHub App client ID, or "" before there is one',
    );
  }
  return Object.freeze({ appClientId });
}

/** Checks a parsed `brand.json` and returns it typed; throws naming the first bad field. */
export function parseBrand(value: unknown): Brand {
  if (!isRecord(value)) throw new Error('brand.json must contain a JSON object');
  const record = value;
  for (const field of FIELDS) {
    const text = record[field];
    if (typeof text !== 'string' || text.trim() === '') {
      throw new Error(`brand.json: "${field}" must be a non-empty string`);
    }
  }
  if (!/^[a-z0-9][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)+$/i.test(record['appId'] as string)) {
    throw new Error('brand.json: "appId" must be reverse-DNS, like "dev.example.app"');
  }
  if (!/^[a-z0-9][a-z0-9-]*$/.test(record['executableName'] as string)) {
    throw new Error('brand.json: "executableName" must be lowercase letters, digits and dashes');
  }
  if (/[/\\:*?"<>|]/.test(record['dataFolder'] as string)) {
    throw new Error('brand.json: "dataFolder" must be a single folder name');
  }
  if (!/^https:\/\//.test(record['website'] as string)) {
    throw new Error('brand.json: "website" must be an https:// URL');
  }
  const applets = parseApplets(record['applets']);
  const icon = parseIcon(record['icon']);
  const github = parseGitHub(record['github']);
  return Object.freeze({
    name: record['name'] as string,
    appId: record['appId'] as string,
    executableName: record['executableName'] as string,
    dataFolder: record['dataFolder'] as string,
    website: record['website'] as string,
    applets,
    icon,
    github,
  });
}

/** The current brand, from `brand.json`. */
export const brand: Brand = parseBrand(raw);

function appletOf(id: string, current: Brand): AppletBrand {
  const applet = Object.hasOwn(current.applets, id) ? current.applets[id as BrandAppletId] : undefined;
  if (!applet) throw new Error(`brand.json has no applet "${id}"`);
  return applet;
}

/** The applet's display name: `{applet.<id>}`. */
export function appletName(id: BrandAppletId, current: Brand = brand): string {
  return appletOf(id, current).name;
}

/** What the applet is for, beside its name in the sidebar: `{applet.<id>.descriptor}`. */
export function appletDescriptor(id: BrandAppletId, current: Brand = brand): string {
  return appletOf(id, current).descriptor;
}

/** The applet's name and descriptor, for the switcher: '<name> · <descriptor>'. */
export function appletTitle(id: BrandAppletId, current: Brand = brand): string {
  const applet = appletOf(id, current);
  return `${applet.name} · ${applet.descriptor}`;
}

/** The product and applet name, for headings and the window title: '{brand} <name>'. */
export function appletFullTitle(id: BrandAppletId, current: Brand = brand): string {
  return `${current.name} ${appletOf(id, current).name}`;
}

/** A mark's drawing: path data on a 100-unit square, its main shape and the far wing in shade. */
export interface BrandMark {
  readonly main: string;
  readonly shade: string;
}

/**
 * The brand's mark without the icon's tile or colours, for the app to draw in its own (monochrome) colours: the applet
 * rail draws it in `currentColor` (design-language design §7 item 11).
 */
export function brandMark(current: Brand = brand): BrandMark {
  const { main, shade } = marks[current.icon.mark];
  return { main, shade };
}

const APPLET_PLACEHOLDER = /\{applet\.([a-z][a-z0-9]*)(?:\.(descriptor|title))?\}/g;

/**
 * Fills the brand placeholders in `text`: `{brand}` becomes the product name, `{applet.<id>}` the applet's name,
 * `{applet.<id>.descriptor}` its descriptor and `{applet.<id>.title}` its title ('<name> · <descriptor>').
 * Throws on an applet id `brand.json` doesn't list.
 */
export function withBrand(text: string, current: Brand = brand): string {
  return text
    .replace(APPLET_PLACEHOLDER, (_match, id: string, part: 'descriptor' | 'title' | undefined) => {
      if (part === 'title') return appletTitle(id as BrandAppletId, current);
      const applet = appletOf(id, current);
      return part === 'descriptor' ? applet.descriptor : applet.name;
    })
    .replaceAll('{brand}', current.name);
}

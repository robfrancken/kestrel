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
  return Object.freeze({
    name: record['name'] as string,
    appId: record['appId'] as string,
    executableName: record['executableName'] as string,
    dataFolder: record['dataFolder'] as string,
    website: record['website'] as string,
    applets,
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

/** The applet's name and descriptor, for the switcher: '<name> · <descriptor>'. */
export function appletTitle(id: BrandAppletId, current: Brand = brand): string {
  const applet = appletOf(id, current);
  return `${applet.name} · ${applet.descriptor}`;
}

/** The product and applet name, for headings and the window title: '{brand} <name>'. */
export function appletFullTitle(id: BrandAppletId, current: Brand = brand): string {
  return `${current.name} ${appletOf(id, current).name}`;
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

import raw from '../brand.json';

/**
 * The product's user-facing identity (suite foundation design §3.1). Edit `brand.json` to rebrand;
 * nothing else in the repository names the product.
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
}

const FIELDS = ['name', 'appId', 'executableName', 'dataFolder', 'website'] as const;

/** Checks a parsed `brand.json` and returns it typed; throws naming the first bad field. */
export function parseBrand(value: unknown): Brand {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('brand.json must contain a JSON object');
  }
  const record = value as Record<string, unknown>;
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
  return Object.freeze({
    name: record['name'] as string,
    appId: record['appId'] as string,
    executableName: record['executableName'] as string,
    dataFolder: record['dataFolder'] as string,
    website: record['website'] as string,
  });
}

/** The current brand, from `brand.json`. */
export const brand: Brand = parseBrand(raw);

/** Replaces every `{brand}` in `text` with the brand name. */
export function withBrand(text: string, current: Brand = brand): string {
  return text.replaceAll('{brand}', current.name);
}

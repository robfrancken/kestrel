import { SETTING_KEYS, SettingsSchema, type SettingKey, type Settings } from '@suite/contracts';

// Settings export and import (WP 2.7 item 5): an app-level JSON file holding the settings object and nothing else
// (settings hold no secrets). An import is validated completely against the schema, then previewed value by value,
// before anything changes.

const FORMAT = 'suite.settings';
const VERSION = 1;

export type ImportReason =
  | { code: 'notJson' }
  | { code: 'notSettings' }
  | { code: 'version'; detail: string }
  | { code: 'invalidValue'; detail: string }
  | { code: 'unknownKey'; detail: string };

export type ImportResult = { ok: true; settings: Partial<Settings> } | { ok: false; reason: ImportReason };

export function exportSettings(settings: Settings): string {
  return `${JSON.stringify({ format: FORMAT, version: VERSION, settings }, null, 2)}\n`;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function parseSettingsFile(text: string): ImportResult {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, reason: { code: 'notJson' } };
  }
  if (!isRecord(data) || data['format'] !== FORMAT || !isRecord(data['settings']))
    return { ok: false, reason: { code: 'notSettings' } };
  if (data['version'] !== VERSION)
    return { ok: false, reason: { code: 'version', detail: String(data['version']) } };
  const entries = Object.entries(data['settings']);
  const unknown = entries.filter(([key]) => !(SETTING_KEYS as string[]).includes(key)).map(([key]) => key);
  if (unknown.length > 0) return { ok: false, reason: { code: 'unknownKey', detail: unknown.join(', ') } };
  const settings: Record<string, unknown> = {};
  const invalid: string[] = [];
  for (const [key, value] of entries) {
    const result = SettingsSchema.shape[key as SettingKey].unwrap().safeParse(value);
    if (result.success) settings[key] = result.data;
    else invalid.push(key);
  }
  if (invalid.length > 0) return { ok: false, reason: { code: 'invalidValue', detail: invalid.join(', ') } };
  return { ok: true, settings: settings };
}

/** The keys whose imported value differs from the current one. */
export function changedKeys(current: Settings, imported: Partial<Settings>): SettingKey[] {
  return (Object.keys(imported) as SettingKey[]).filter(
    (key) => JSON.stringify(imported[key]) !== JSON.stringify(current[key]),
  );
}

/** One value an import would change: a whole setting, or one field inside an object setting. */
export interface ImportChange {
  key: SettingKey;
  /** The dotted path to the changed field inside an object setting; '' for the whole value. */
  path: string;
  /** undefined: the field isn't there. */
  before: unknown;
  after: unknown;
  /** A safety setting (isSafetySetting): an import could make actions ask less, or make {brand} start a program. */
  safety: boolean;
}

const SAFETY_PREFIXES = ['safety.', 'protection.'];

/** Safety settings outside those prefixes: a confirm the import could turn off, and the programs {brand} starts. */
const SAFETY_KEYS: ReadonlySet<SettingKey> = new Set<SettingKey>([
  'query.confirmCloseWithTransaction',
  'shell.editorCommand',
  'code.phpBinary',
  'transfer.toolPaths',
  'connections.ssmPluginPath',
  'connections.awsCliPath',
  'connections.kubectlPath',
  'connections.azCliPath',
]);

const isSafetySetting = (key: SettingKey): boolean =>
  SAFETY_KEYS.has(key) || SAFETY_PREFIXES.some((prefix) => key.startsWith(prefix));

function leafChanges(
  path: string,
  before: unknown,
  after: unknown,
): Pick<ImportChange, 'path' | 'before' | 'after'>[] {
  if (isRecord(before) && isRecord(after))
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((field) =>
      leafChanges(path === '' ? field : `${path}.${field}`, before[field], after[field]),
    );
  return JSON.stringify(before) === JSON.stringify(after) ? [] : [{ path, before, after }];
}

/** Every value an import would change, old and new, down to the field; safety settings first. */
export function importChanges(current: Settings, imported: Partial<Settings>): ImportChange[] {
  const changes = changedKeys(current, imported).flatMap((key) =>
    leafChanges('', current[key], imported[key]).map((change) => ({
      key,
      ...change,
      safety: isSafetySetting(key),
    })),
  );
  return [...changes.filter((c) => c.safety), ...changes.filter((c) => !c.safety)];
}

import { readFile } from 'node:fs/promises';

import { withBrand } from '@suite/brand';
import {
  suiteError,
  type ConnectionDraft,
  type EngineId,
  type EnvironmentTag,
  type ExternalSource,
  type ImportCandidate,
  type SecretKey,
  type SecretPolicy,
  type SshHop,
} from '@suite/contracts';
import { DOMParser } from '@xmldom/xmldom';

// Helpers every importer shares: candidate keys, an empty draft, tolerant field readers and file loading.

/** Engines v1 can import; any other engine becomes a candidate with `supported: false`. */
const SUPPORTED: readonly EngineId[] = ['postgres', 'mysql', 'mariadb', 'sqlite'];

/**
 * A candidate's key: `source:folder/folder:id`, each part URI-encoded. The import params carry only keys and drafts,
 * so the key tells the import which source a candidate came from and which folders to rebuild as groups.
 */
export function candidateKey(source: ExternalSource, folders: readonly string[], id: string): string {
  return [source, folders.map(encodeURIComponent).join('/'), encodeURIComponent(id)].join(':');
}

export function parseKey(key: string): { source: string; folders: string[]; id: string } {
  const [source = '', folders = '', ...id] = key.split(':');
  return {
    source,
    folders: folders === '' ? [] : folders.split('/').map(decodeURIComponent),
    id: decodeURIComponent(id.join(':')),
  };
}

/** A draft with every field at its default: no group, `development`, TLS preferred (disabled for files). */
export function emptyDraft(name: string, engine: EngineId): ConnectionDraft {
  return {
    name,
    engine,
    groupId: null,
    color: null,
    environment: 'development',
    safeMode: 'default',
    host: null,
    port: null,
    socketPath: null,
    database: null,
    user: null,
    file: null,
    ssl: { mode: engine === 'sqlite' ? 'disable' : 'prefer', caFile: null, certFile: null, keyFile: null },
    ssh: null,
    options: {},
    secretPolicy: {},
  };
}

export const hop = (fields: Partial<SshHop>): SshHop => ({
  alias: null,
  host: null,
  port: null,
  user: null,
  auth: 'auto',
  keyFile: null,
  ...fields,
});

export interface CandidateInput {
  source: ExternalSource;
  folders: readonly string[];
  id: string;
  draft: ConnectionDraft;
  warnings?: string[];
  /** Plaintext secrets read from the source (only when the read included secrets). */
  secrets?: Partial<Record<SecretKey, string>>;
  /** Extra secrets the source uses that should be asked for, e.g. a key passphrase. */
  ask?: SecretKey[];
  /** The source's own name for an unsupported engine, for the warning. */
  engineLabel?: string;
}

/** Collects one read's candidates and secrets, keeping keys unique even when a source repeats an id. */
export class CandidateList {
  readonly candidates: ImportCandidate[] = [];
  readonly secrets = new Map<string, Partial<Record<SecretKey, string>>>();
  private readonly keys = new Set<string>();

  add(input: CandidateInput): void {
    let key = candidateKey(input.source, input.folders, input.id);
    for (let n = 2; this.keys.has(key); n++)
      key = candidateKey(input.source, input.folders, `${input.id}#${n}`);
    this.keys.add(key);

    const { draft } = input;
    const secrets = Object.fromEntries(
      Object.entries(input.secrets ?? {}).filter(([, value]) => value !== ''),
    ) as Partial<Record<SecretKey, string>>;
    const policy: Partial<Record<SecretKey, SecretPolicy>> = {};
    const wanted: SecretKey[] = [...(input.ask ?? [])];
    if (draft.engine !== 'sqlite') wanted.unshift('dbPassword');
    draft.ssh?.hops.forEach((h, i) => {
      if (h.auth === 'password') wanted.push(`sshPassword:${i}`);
    });
    for (const secretKey of wanted) if (secrets[secretKey] === undefined) policy[secretKey] = 'ask';
    draft.secretPolicy = { ...policy, ...draft.secretPolicy };

    const supported = SUPPORTED.includes(draft.engine);
    const warnings = [...(input.warnings ?? [])];
    if (!supported)
      warnings.unshift(
        withBrand(`${input.engineLabel ?? draft.engine} connections are not supported by {brand} yet.`),
      );
    const secretsIncluded = Object.keys(secrets).length > 0;
    if (secretsIncluded) this.secrets.set(key, secrets);
    this.candidates.push({
      key,
      name: draft.name,
      engine: draft.engine,
      draft,
      warnings,
      secretsIncluded,
      supported,
    });
  }
}

// Tolerant field readers: sources store numbers as strings, booleans as 0/1, and leave fields out or empty.

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A non-empty trimmed string, or null. Numbers are accepted and turned into strings. */
export function text(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/** A TCP port, or null when absent, empty or out of range. */
export function port(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(text(value) ?? NaN);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : null;
}

export function flag(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const t = text(value)?.toLowerCase();
  return t === 'true' || t === '1' || t === 'yes';
}

/** '#RRGGBB' from '#rrggbb' or 'rrggbb', else null. */
export function hexColor(value: unknown): string | null {
  const match = /^#?([0-9a-f]{6})$/i.exec(text(value) ?? '');
  return match?.[1] ? `#${match[1].toUpperCase()}` : null;
}

const ENVIRONMENTS: readonly EnvironmentTag[] = ['local', 'development', 'testing', 'staging', 'production'];

export function environment(value: unknown): EnvironmentTag | null {
  const t = text(value)?.toLowerCase();
  return ENVIRONMENTS.find((e) => e === t) ?? null;
}

/** How every source reports a failed read of `file`: NOT_FOUND when it doesn't exist, IO_ERROR otherwise. */
export function sourceFileError(file: string, error: unknown): Error {
  if ((error as NodeJS.ErrnoException).code === 'ENOENT')
    return suiteError('NOT_FOUND', `No file at ${file}`);
  return suiteError('IO_ERROR', `Could not read ${file}`, { detail: (error as Error).message });
}

/** A file's contents: NOT_FOUND when it doesn't exist, IO_ERROR when it can't be read. */
export async function readSourceFile(file: string): Promise<Buffer> {
  try {
    return await readFile(file);
  } catch (error) {
    throw sourceFileError(file, error);
  }
}

/** `name`, or the first of `name (imported)`, `name (imported 2)`, … that isn't in `taken`. */
export function uniqueName(taken: ReadonlySet<string>, name: string): string {
  if (!taken.has(name)) return name;
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? `${name} (imported)` : `${name} (imported ${n})`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** An XML property list, or JSON when the text is JSON (TablePlus for Windows). INVALID_INPUT otherwise. */
export function parsePropertyList(data: Buffer, what: string): unknown {
  if (data.subarray(0, 6).toString('latin1') === 'bplist')
    throw suiteError('INVALID_INPUT', `${what} is a binary property list, which can't be read yet`);
  const source = data.toString('utf8').replace(/^\uFEFF/, '');
  try {
    return /^\s*[[{]/.test(source) ? (JSON.parse(source) as unknown) : parseXmlPlist(source);
  } catch (error) {
    throw suiteError('INVALID_INPUT', `${what} could not be read`, { detail: (error as Error).message });
  }
}

const fail = (message: string): never => {
  throw new Error(message);
};

/** Parses an XML property list strictly: any XML error or unexpected element throws. */
function parseXmlPlist(xml: string): unknown {
  const doc = new DOMParser({
    errorHandler: { warning: () => undefined, error: fail, fatalError: fail },
  }).parseFromString(xml, 'text/xml');
  const root = doc.documentElement;
  if (root?.nodeName !== 'plist') fail('Not a property list');
  const values = elements(root);
  if (values.length !== 1 || !values[0]) fail('A property list holds exactly one value');
  return plistValue(values[0] as Element);
}

function elements(node: Element): Element[] {
  const found: Element[] = [];
  for (let child = node.firstChild; child !== null; child = child.nextSibling)
    if (child.nodeType === 1) found.push(child as Element);
  return found;
}

function plistValue(node: Element): unknown {
  const content = node.textContent ?? '';
  switch (node.nodeName) {
    case 'dict': {
      const children = elements(node);
      const dict: Record<string, unknown> = {};
      for (let i = 0; i < children.length; i += 2) {
        const key = children[i];
        const value = children[i + 1];
        if (key?.nodeName !== 'key' || value === undefined) fail('A dict key has no value');
        dict[key?.textContent ?? ''] = plistValue(value as Element);
      }
      return dict;
    }
    case 'array':
      return elements(node).map(plistValue);
    case 'string':
      return content;
    case 'integer':
    case 'real':
      return Number(content);
    case 'true':
      return true;
    case 'false':
      return false;
    case 'date':
      return content;
    case 'data':
      return Buffer.from(content.replace(/\s+/g, ''), 'base64');
    default:
      return fail(`Unexpected <${node.nodeName}> in a property list`);
  }
}

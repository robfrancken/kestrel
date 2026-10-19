import {
  SQL_FILE_MAX_BYTES,
  SqlFileEncodingSchema,
  SqlFileEolSchema,
  suiteError,
  type SqlFileEncoding,
  type SqlFileEol,
  type SqlFileStat,
  type SqlFileVersion,
} from '@suite/contracts';

import { MOCK_SQL_FILES, type MockSqlFile } from '../fixtures/files';
import { defineMockHandlers } from '../runtime/define';
import { objectOf, stringValue, type Validator } from '../runtime/persist';
import type { MockState } from '../runtime/state';

// sqlFiles.* (database 1.x §6.2) in browser mode. The "disk" is the persisted slice suite.mock.v1.<scenario>.sqlFiles
// (path → text, encoding, line endings, modifiedAt), read from storage on every call, so a browser test changes or
// deletes a file "outside" by editing that key. Hashes are SHA-256 of the bytes the core would write, so versions
// match the core's for the same text.

type Disk = Record<string, MockSqlFile>;

const FileSchema = objectOf<MockSqlFile>({
  text: stringValue,
  encoding: SqlFileEncodingSchema,
  eol: SqlFileEolSchema,
  modifiedAt: stringValue,
});

const DiskSchema: Validator<Disk> = {
  safeParse(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return { success: false };
    const data: Disk = {};
    for (const [path, file] of Object.entries(value)) {
      const parsed = FileSchema.safeParse(file);
      if (!parsed.success) return { success: false };
      data[path] = parsed.data;
    }
    return { success: true, data };
  },
};

/** The disk without storage (tests), and the last one written. */
const memory = new WeakMap<MockState, Disk>();

/** The disk as storage holds it now; the scenario's files the first time. */
function disk(mock: MockState): Disk {
  const first = !memory.has(mock);
  if (first) memory.set(mock, mock.scenario.files ? structuredClone(MOCK_SQL_FILES) : {});
  // appletSlice registers the slice's writer and reads what storage holds now.
  const stored = mock.appletSlice('sqlFiles', DiskSchema, () => memory.get(mock));
  if (stored !== undefined) memory.set(mock, stored);
  else if (first && mock.scenario.files) mock.persist('sqlFiles');
  return memory.get(mock)!;
}

function save(mock: MockState, files: Disk): void {
  memory.set(mock, files);
  mock.persist('sqlFiles');
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const BOMS: Record<SqlFileEncoding, number[]> = {
  utf8: [],
  utf8bom: [0xef, 0xbb, 0xbf],
  utf16le: [0xff, 0xfe],
  utf16be: [0xfe, 0xff],
};

/** The bytes the core writes for this text (core/src/files/encoding.ts): line endings, encoding, BOM. */
function encode(text: string, encoding: SqlFileEncoding, eol: SqlFileEol): Uint8Array<ArrayBuffer> {
  const wellFormed = text.replace(LONE_SURROGATE, '\uFFFD');
  const ended = eol === 'crlf' ? wellFormed.replace(/\r?\n/g, '\r\n') : wellFormed;
  const bom = BOMS[encoding];
  if (encoding === 'utf8' || encoding === 'utf8bom') {
    const body = new TextEncoder().encode(ended);
    const bytes = new Uint8Array(bom.length + body.length);
    bytes.set(bom);
    bytes.set(body, bom.length);
    return bytes;
  }
  const bytes = new Uint8Array(bom.length + ended.length * 2);
  bytes.set(bom);
  const [low, high] = encoding === 'utf16le' ? [0, 1] : [1, 0];
  for (let index = 0; index < ended.length; index++) {
    const unit = ended.charCodeAt(index);
    bytes[bom.length + index * 2 + low] = unit & 0xff;
    bytes[bom.length + index * 2 + high] = unit >> 8;
  }
  return bytes;
}

async function version(file: MockSqlFile): Promise<SqlFileVersion> {
  const bytes = encode(file.text, file.encoding, file.eol);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return {
    hash: [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join(''),
    size: bytes.length,
    modifiedAt: file.modifiedAt,
  };
}

const name = (path: string) => path.split(/[\\/]/).pop() ?? path;

export default defineMockHandlers({
  'sqlFiles.read': async ({ path }, { mock }) => {
    const file = disk(mock)[path];
    if (file === undefined) throw suiteError('NOT_FOUND', `${name(path)} is no longer on disk`);
    const current = await version(file);
    if (current.size > SQL_FILE_MAX_BYTES)
      throw suiteError('INVALID_INPUT', `${name(path)} is over 5 MB`, {
        data: { reason: 'tooLarge' },
        hint: 'Use File → Run SQL file… for files this large',
      });
    return { path, text: file.text, encoding: file.encoding, eol: file.eol, ...current };
  },
  'sqlFiles.write': async ({ path, text, encoding, eol, expect }, { mock }) => {
    const written: MockSqlFile = {
      text: text.replace(LONE_SURROGATE, '�'),
      encoding,
      eol,
      modifiedAt: mock.iso(),
    };
    const next = await version(written);
    if (next.size > SQL_FILE_MAX_BYTES)
      throw suiteError('INVALID_INPUT', `${name(path)} would be over 5 MB`, { data: { reason: 'tooLarge' } });
    const files = disk(mock);
    const existing = files[path];
    const current = existing === undefined ? null : await version(existing);
    if (expect === 'new' && current !== null) return { status: 'exists', current };
    if (typeof expect === 'object' && current?.hash !== expect.hash) return { status: 'changed', current };
    save(mock, { ...files, [path]: written });
    return { status: 'written', ...next };
  },
  'sqlFiles.stat': async ({ paths }, { mock }) => {
    const files = disk(mock);
    return Promise.all(
      paths.map(async (path): Promise<SqlFileStat> => {
        const file = files[path];
        return file === undefined
          ? { path, exists: false }
          : { path, exists: true, ...(await version(file)) };
      }),
    );
  },
  // Browser mode has no native dialogs (a prompt types the path), so the mock grants every path and forgets none.
  'sqlFiles.forget': () => undefined,
});

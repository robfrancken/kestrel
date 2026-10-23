import { createHash } from 'node:crypto';
import { Transform, type TransformCallback } from 'node:stream';

import { suiteError } from '@suite/contracts';

// The upload's archive, checked as it streams (deploy Phase 2 plan PR 18, DEPLOY-29): every header of the tar that
// `git archive` writes is read before its bytes leave this machine, and anything the stage script shouldn't unpack is
// refused. The archive must be POSIX ustar, begin with git's global header naming the commit, and hold only plain
// files, folders and links, each at a relative path with no `.` or `..` segment and no control character, none twice,
// none under a link, and no mode beyond 0777. Nothing may follow the end-of-archive blocks, and it may not grow past
// its bound. What git archives but a checkout would fill is refused too: a Git LFS pointer, and a submodule, which git
// writes as an empty folder (a commit's own folders are never empty). The bytes and their SHA-256 are counted as they pass, for the plan and for the stage, which checks it got
// exactly these bytes before it unpacks them.

const BLOCK = 512;
/** A pax header's records: git writes a path or a link's target, at most a few KiB. */
const PAX_MAX_BYTES = 64 * 1024;
/** The largest Git LFS pointer file; a file this small is read to see whether it is one. */
const LFS_POINTER_MAX = 1024;
const LFS_POINTER = /^version https:\/\/(?:git-lfs\.github\.com\/spec\/v1|hawser\.github\.com\/spec\/v1)\n/;
/** The per-file pax keys git writes, and the harmless ones; `size` would let the header's own size lie. */
const PAX_FILE_KEYS: ReadonlySet<string> = new Set(['path', 'linkpath', 'mtime', 'comment']);
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const utf8 = new TextDecoder('utf-8', { fatal: true });

/** What passed: the archive's size and its SHA-256. */
export interface TarSummary {
  bytes: number;
  sha256: string;
}

const refused = (message: string) =>
  suiteError('INVALID_INPUT', message, {
    hint: 'Upload deploys only plain files, folders and links of the commit. Deploy it with a fetch on the Server instead.',
  });

/** A NUL-terminated header field as text; INVALID_INPUT when it isn't UTF-8. */
function field(block: Buffer, start: number, end: number): string {
  const raw = block.subarray(start, end);
  const nul = raw.indexOf(0);
  try {
    return utf8.decode(nul === -1 ? raw : raw.subarray(0, nul));
  } catch {
    throw refused('The archive names a member in something other than UTF-8');
  }
}

/** An octal number field (git never writes base-256, which a bounded archive doesn't need). */
function octal(block: Buffer, start: number, end: number): number {
  const text = field(block, start, end).trim();
  if (!/^[0-7]{1,12}$/.test(text)) throw refused('The archive has a header that isn’t ustar');
  return parseInt(text, 8);
}

/** The header's checksum: the sum of its bytes with the checksum field read as spaces. */
function checksum(block: Buffer): number {
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : (block[i] ?? 0);
  return sum;
}

/** A pax header's records, `<length> <key>=<value>\n` each. */
function paxRecords(body: Buffer): Map<string, string> {
  const records = new Map<string, string>();
  let at = 0;
  while (at < body.length) {
    const space = body.indexOf(0x20, at);
    // Decimal only: Number() would take `0x13` or `1e1`.
    const digits = space === -1 ? '' : body.subarray(at, space).toString('latin1');
    const length = /^[1-9][0-9]{0,5}$/.test(digits) ? Number(digits) : NaN;
    if (!Number.isInteger(length) || length <= space - at || at + length > body.length)
      throw refused('The archive has a pax header it can’t read');
    const record = body.subarray(space + 1, at + length);
    const equals = record.indexOf(0x3d);
    if (equals <= 0 || record[record.length - 1] !== 0x0a)
      throw refused('The archive has a pax header it can’t read');
    let key: string;
    let value: string;
    try {
      key = utf8.decode(record.subarray(0, equals));
      value = utf8.decode(record.subarray(equals + 1, record.length - 1));
    } catch {
      throw refused('The archive has a pax header that isn’t UTF-8');
    }
    records.set(key, value);
    at += length;
  }
  return records;
}

/** Refuses a member's path the stage shouldn't unpack; answers it without a folder's trailing `/`. */
function checkedPath(raw: string, folder: boolean): string {
  const path = folder && raw.endsWith('/') ? raw.slice(0, -1) : raw;
  if (CONTROL.test(path)) throw refused('The archive names a member with a control character in it');
  const shown = JSON.stringify(Array.from(path).slice(0, 200).join(''));
  if (path === '' || path.startsWith('/'))
    throw refused(`The archive has a member at an absolute path: ${shown}`);
  if (path.split('/').some((segment) => segment === '' || segment === '.' || segment === '..'))
    throw refused(`The archive has a member outside the release: ${shown}`);
  return path;
}

export class TarCheck extends Transform {
  private bytes = 0;
  private readonly hash = createHash('sha256');
  /** Bytes still to pass unread: a file's data and its padding. */
  private skip = 0;
  /** A header, or a pax body padded to whole blocks, being gathered. */
  private gathered: Buffer[] = [];
  private gatheredBytes = 0;
  private want = BLOCK;
  /** The pax header being gathered: its type and its size without padding. */
  private pax: { type: 'x' | 'g'; size: number } | null = null;
  /** A small file being gathered, to see whether it is a Git LFS pointer: its size without padding. */
  private small: number | null = null;
  /** The next member's pax records. */
  private next: Map<string, string> | null = null;
  private headers = 0;
  private ended = false;
  private readonly seen = new Set<string>();
  private readonly links = new Set<string>();
  /** The folders, and the folders something is in: one with nothing in it is a submodule. */
  private readonly folders = new Set<string>();
  private readonly parents = new Set<string>();

  constructor(private readonly options: { maxBytes: number; commit: string }) {
    super();
  }

  /** The size and SHA-256 of what passed; only once the stream ended without an error. */
  summary(): TarSummary {
    return { bytes: this.bytes, sha256: this.hash.copy().digest('hex') };
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback): void {
    try {
      this.bytes += chunk.length;
      if (this.bytes > this.options.maxBytes)
        throw suiteError(
          'INVALID_INPUT',
          `The release is larger than ${Math.floor(this.options.maxBytes / (1024 * 1024))} MiB`,
          { hint: 'Leave large files out of the repository, or deploy with a fetch on the Server.' },
        );
      this.hash.update(chunk);
      this.scan(chunk);
      done(null, chunk);
    } catch (error) {
      done(error as Error);
    }
  }

  override _flush(done: TransformCallback): void {
    done(this.ended ? null : refused('The archive ended before its end-of-archive blocks'));
  }

  private scan(chunk: Buffer): void {
    let at = 0;
    while (at < chunk.length) {
      if (this.skip > 0) {
        const n = Math.min(this.skip, chunk.length - at);
        this.skip -= n;
        at += n;
        continue;
      }
      if (this.ended) {
        if (chunk.subarray(at).some((byte) => byte !== 0))
          throw refused('The archive has data after its end-of-archive blocks');
        return;
      }
      const n = Math.min(this.want - this.gatheredBytes, chunk.length - at);
      this.gathered.push(chunk.subarray(at, at + n));
      this.gatheredBytes += n;
      at += n;
      if (this.gatheredBytes < this.want) return;
      const block = Buffer.concat(this.gathered);
      this.gathered = [];
      this.gatheredBytes = 0;
      this.want = BLOCK;
      if (this.pax) this.paxBody(block.subarray(0, this.pax.size));
      else if (this.small !== null) this.smallFile(block.subarray(0, this.small));
      else this.header(block);
    }
  }

  private paxBody(body: Buffer): void {
    const { type } = this.pax ?? { type: 'x' };
    this.pax = null;
    const records = paxRecords(body);
    if (type === 'g') {
      // git's own, first: `comment=<commit>`. It is what says the archive is of the commit, not of a working tree.
      if (this.headers !== 1 || records.size !== 1 || records.get('comment') !== this.options.commit)
        throw refused('The archive isn’t git’s archive of the commit');
      return;
    }
    for (const key of records.keys())
      if (!PAX_FILE_KEYS.has(key)) throw refused('The archive has a pax header it doesn’t take');
    this.next = records;
  }

  private smallFile(data: Buffer): void {
    this.small = null;
    if (LFS_POINTER.test(data.toString('latin1')))
      throw refused('The commit has a Git LFS pointer, and upload sends no Git LFS file');
  }

  private header(block: Buffer): void {
    if (block.every((byte) => byte === 0)) {
      if (this.next !== null) throw refused('The archive ended after a pax header');
      this.ended = true;
      const empty = [...this.folders].find((folder) => !this.parents.has(folder));
      if (empty !== undefined)
        throw refused(
          `The commit has a submodule at ${JSON.stringify(empty)}, and upload sends no submodule’s files`,
        );
      return;
    }
    this.headers += 1;
    if (field(block, 257, 263) !== 'ustar' || block[262] !== 0 || field(block, 263, 265) !== '00')
      throw refused('The archive isn’t POSIX ustar');
    if (octal(block, 148, 156) !== checksum(block)) throw refused('The archive has a damaged header');
    const type = String.fromCharCode(block[156] ?? 0);
    const size = octal(block, 124, 136);
    if (this.headers === 1 && type !== 'g') throw refused('The archive isn’t git’s archive of the commit');
    if (type === 'x' || type === 'g') {
      if (this.next !== null) throw refused('The archive has two pax headers for one member');
      if (size > PAX_MAX_BYTES) throw refused('The archive has a pax header that is too large');
      this.pax = { type, size };
      this.want = Math.ceil(size / BLOCK) * BLOCK;
      if (this.want === 0) this.paxBody(Buffer.alloc(0));
      return;
    }
    const records = this.next ?? new Map<string, string>();
    this.next = null;
    if (octal(block, 100, 108) > 0o777) throw refused('The archive has a member with a special mode');
    const name = field(block, 0, 100);
    const prefix = field(block, 345, 500);
    const ustar = prefix === '' ? name : `${prefix}/${name}`;
    if (type !== '0' && type !== '\0' && type !== '5' && type !== '2')
      throw refused('The archive has a member that isn’t a file, a folder or a link');
    // An unpacker that ignores the pax path takes the ustar name: both must be safe.
    const path = checkedPath(records.get('path') ?? ustar, type === '5');
    if (records.has('path')) checkedPath(ustar, type === '5');
    if (this.seen.has(path)) throw refused('The archive has a member twice');
    const segments = path.split('/');
    for (let n = 1; n < segments.length; n++)
      if (this.links.has(segments.slice(0, n).join('/')))
        throw refused('The archive has a member under a link');
    this.seen.add(path);
    for (let n = 1; n < segments.length; n++) this.parents.add(segments.slice(0, n).join('/'));
    if (type === '2') {
      const target = records.get('linkpath') ?? field(block, 157, 257);
      if (size !== 0 || target === '' || CONTROL.test(target))
        throw refused('The archive has a damaged link');
      this.links.add(path);
    } else if (type === '5') {
      if (size !== 0) throw refused('The archive has a damaged folder');
      this.folders.add(path);
    } else if (size > 0 && size <= LFS_POINTER_MAX) {
      this.small = size;
      this.want = Math.ceil(size / BLOCK) * BLOCK;
    } else this.skip = Math.ceil(size / BLOCK) * BLOCK;
  }
}

import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

import { ZipFile } from 'yazl';

// Local fixtures for the managed-runtime installer (sites Phase 3 plan §3.1, PR 2): archives built in memory, hostile
// entries included, and a loopback server that serves them. Nothing here reaches the network or a real runtime.

export interface TarEntry {
  name: string;
  /** '0' file, '1' hard link, '2' symlink, '3' char device, '5' directory, '6' FIFO. */
  type?: '0' | '1' | '2' | '3' | '5' | '6';
  body?: string | Buffer;
  mode?: number;
  linkname?: string;
}

const octal = (value: number, width: number): string => value.toString(8).padStart(width - 1, '0') + '\0';

/** A raw ustar header: lets a test write names and types a well-behaved tar tool would refuse. */
function header(entry: TarEntry, size: number): Buffer {
  const block = Buffer.alloc(512);
  block.write(entry.name, 0, 100, 'utf8');
  block.write(octal(entry.mode ?? (entry.type === '5' ? 0o755 : 0o644), 8), 100, 8, 'ascii');
  block.write(octal(0, 8), 108, 8, 'ascii');
  block.write(octal(0, 8), 116, 8, 'ascii');
  block.write(octal(size, 12), 124, 12, 'ascii');
  block.write(octal(0, 12), 136, 12, 'ascii');
  block.write('        ', 148, 8, 'ascii');
  block.write(entry.type ?? '0', 156, 1, 'ascii');
  block.write(entry.linkname ?? '', 157, 100, 'utf8');
  block.write('ustar\0', 257, 6, 'ascii');
  block.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(octal(sum, 7) + ' ', 148, 8, 'ascii');
  return block;
}

/** An uncompressed tar of `entries`. */
export function tarOf(entries: readonly TarEntry[]): Buffer {
  const parts: Buffer[] = [];
  for (const entry of entries) {
    const body = Buffer.from(entry.body ?? '');
    const type = entry.type ?? '0';
    const size = type === '0' ? body.length : 0;
    parts.push(header(entry, size));
    if (size > 0) parts.push(body, Buffer.alloc((512 - (size % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

export const tarGzOf = (entries: readonly TarEntry[]): Buffer => gzipSync(tarOf(entries));

export interface ZipEntry {
  name: string;
  /** Text, or bytes as they are (a driver's binary). */
  body?: string | Buffer;
  mode?: number;
}

/**
 * A zip of `entries`. yazl refuses unsafe names, so `rename` swaps a placeholder for one afterwards: the name is
 * stored twice (local header and central directory) and no checksum covers it.
 */
export async function zipOf(
  entries: readonly ZipEntry[],
  rename?: { from: string; to: string },
): Promise<Buffer> {
  const zip = new ZipFile();
  for (const entry of entries)
    zip.addBuffer(
      Buffer.from(entry.body ?? ''),
      entry.name,
      entry.mode === undefined ? {} : { mode: entry.mode },
    );
  zip.end();
  const chunks: Buffer[] = [];
  for await (const chunk of zip.outputStream) chunks.push(chunk as Buffer);
  let bytes = Buffer.concat(chunks);
  if (rename) {
    if (rename.from.length !== rename.to.length) throw new Error('A rename keeps the length');
    bytes = Buffer.from(bytes.toString('latin1').replaceAll(rename.from, rename.to), 'latin1');
  }
  return bytes;
}

export const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

export interface FixtureServer {
  port: number;
  url(file: string): string;
  /** Serves `bytes` at /<file>. */
  serve(file: string, bytes: Buffer): void;
  /** How many requests reached the server. */
  readonly hits: number;
  /** Each request's headers, in order. */
  readonly requests: import('node:http').IncomingHttpHeaders[];
  /** Answers /<file> with a 302 to `location`. */
  redirect(file: string, location: string): void;
  /** Sends the first `bytes` of /<file> and then stalls without ending. */
  stall(file: string, bytes: Buffer): void;
  close(): Promise<void>;
}

export async function fixtureServer(): Promise<FixtureServer> {
  const files = new Map<string, (res: import('node:http').ServerResponse) => void>();
  let hits = 0;
  const requests: import('node:http').IncomingHttpHeaders[] = [];
  const server: Server = createServer((req, res) => {
    hits += 1;
    requests.push(req.headers);
    const handler = files.get((req.url ?? '/').slice(1));
    if (handler) handler(res);
    else res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    get hits() {
      return hits;
    },
    requests,
    url: (file) => `http://127.0.0.1:${port}/${file}`,
    serve(file, bytes) {
      files.set(file, (res) => res.writeHead(200, { 'content-length': bytes.length }).end(bytes));
    },
    redirect(file, location) {
      files.set(file, (res) => res.writeHead(302, { location }).end());
    },
    stall(file, bytes) {
      files.set(file, (res) => {
        res.writeHead(200);
        res.write(bytes);
      });
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** A fresh temp folder; `cleanup()` removes every folder made so far. */
export function tempFolders(): { make(): string; cleanup(): void } {
  const made: string[] = [];
  return {
    make() {
      const dir = mkdtempSync(path.join(tmpdir(), 'suite-managed-'));
      made.push(dir);
      return dir;
    },
    cleanup() {
      for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
    },
  };
}

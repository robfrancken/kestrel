import { randomBytes, timingSafeEqual } from 'node:crypto';
import { open, readFile, rename, rm } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import path from 'node:path';

// WP 5.18 plan §3.1.1–§3.1.2: the bridge's token. It is 32 random bytes, kept only in `bridge.json` (0600, written
// whole), and used only as the key of `bridgeProof` (@suite/egress, shared with suite-mcp): neither side ever sends it,
// so a squatter on the socket or pipe learns nothing from a hello.

export const TOKEN_FILE = 'bridge.json';

/** What `suite-mcp` reads to reach the bridge. */
export interface TokenFile {
  v: 1;
  endpoint: string;
  token: string;
  pid: number;
}

/** 32 random bytes, base64url: a token or a nonce. */
export const randomSecret = (): string => randomBytes(32).toString('base64url');

/** Constant-time once the lengths match. */
export function sameProof(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Writes `bridge.json` in `folder`: a `.part` file created 0600, then renamed over the old one. */
export async function writeTokenFile(folder: string, file: TokenFile): Promise<void> {
  const target = path.join(folder, TOKEN_FILE);
  const part = `${target}.part`;
  await rm(part, { force: true });
  const handle = await open(part, 'wx', 0o600);
  try {
    await handle.writeFile(JSON.stringify(file));
  } finally {
    await handle.close();
  }
  await rename(part, target);
}

/** The token file as written; tests and diagnostics only (`suite-mcp` has its own reader). */
export async function readTokenFile(folder: string): Promise<TokenFile> {
  return JSON.parse(await readFile(path.join(folder, TOKEN_FILE), 'utf8')) as TokenFile;
}

/** Removes `bridge.json` and any `.part`; synchronous, so a closing core finishes it before it exits. */
export function removeTokenFile(folder: string): void {
  const target = path.join(folder, TOKEN_FILE);
  rmSync(target, { force: true });
  rmSync(`${target}.part`, { force: true });
}

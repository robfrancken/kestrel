import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import type { RegistryKey, RegistryKeyStatus } from '#core/plugins/registry/keys';
import { signedMessage } from '#core/plugins/registry/signature';

// A fake driver registry for the WP 5.2 tests (plan §3.10): an http server on 127.0.0.1 that serves registry.json and
// release assets, signs with Ed25519 keys it generates (active, next, retired, revoked, and one no release knows),
// records every request, and can tamper with a list or redirect a path.

export type FakeKeyName = RegistryKeyStatus | 'unknown';

interface FakeKey {
  name: FakeKeyName;
  keyId: string;
  publicKey: string;
  privateKey: KeyObject;
}

export interface FakeRegistry {
  /** http://127.0.0.1:<port> */
  origin: string;
  /** Where registry.json is served. */
  url: string;
  /** Every request's method and path, in order. */
  requests: { method: string; path: string }[];
  /** The keys a release knows (every one but `unknown`), with their status; `statuses` overrides some. */
  keys(statuses?: Partial<Record<FakeKeyName, RegistryKeyStatus>>): RegistryKey[];
  keyId(name: FakeKeyName): string;
  /** Signs `index` (its JSON text, or the exact text given) and serves it as registry.json. */
  publish(
    index: object | string,
    opts?: { signWith?: FakeKeyName; tamper?: 'index' | 'signature' | 'noPrefix'; path?: string },
  ): Uint8Array;
  /** Serves raw bytes at `path`, with extra response headers. */
  serve(path: string, bytes: Uint8Array | string, headers?: Record<string, string>): void;
  /** Waits `ms` before answering each request. */
  delay(ms: number): void;
  /** Answers `path` with a 302 to `to`. */
  redirect(path: string, to: string): void;
  close(): Promise<void>;
}

function keyOf(name: FakeKeyName): FakeKey {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  return {
    name,
    keyId: createHash('sha256').update(raw).digest('hex').slice(0, 16),
    publicKey: raw.toString('base64'),
    privateKey,
  };
}

export async function startFakeRegistry(): Promise<FakeRegistry> {
  const keys = (['active', 'next', 'retired', 'revoked', 'unknown'] as const).map(keyOf);
  const byName = (name: FakeKeyName): FakeKey => keys.find((key) => key.name === name) as FakeKey;
  const files = new Map<string, Uint8Array>();
  const redirects = new Map<string, string>();
  const requests: { method: string; path: string }[] = [];
  const extraHeaders = new Map<string, Record<string, string>>();
  let delayMs = 0;

  const server = http.createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://x').pathname;
    requests.push({ method: request.method ?? 'GET', path });
    if (delayMs > 0) setTimeout(() => answer(path, response), delayMs);
    else answer(path, response);
  });
  const answer = (path: string, response: http.ServerResponse) => {
    const to = redirects.get(path);
    if (to !== undefined) {
      response.writeHead(302, { location: to }).end();
      return;
    }
    const body = files.get(path);
    if (!body) {
      response.writeHead(404).end();
      return;
    }
    response
      .writeHead(200, {
        'content-type': 'application/json',
        'content-length': body.byteLength,
        ...extraHeaders.get(path),
      })
      .end(body);
  };
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    origin,
    url: `${origin}/registry.json`,
    requests,
    keys: (statuses = {}) =>
      keys
        .filter((key) => key.name !== 'unknown')
        .map((key) => ({
          keyId: key.keyId,
          publicKey: key.publicKey,
          status: statuses[key.name] ?? (key.name as RegistryKeyStatus),
        })),
    keyId: (name) => byName(name).keyId,
    publish(index, opts = {}) {
      const key = byName(opts.signWith ?? 'active');
      const indexText = typeof index === 'string' ? index : JSON.stringify(index);
      const message = opts.tamper === 'noPrefix' ? Buffer.from(indexText, 'utf8') : signedMessage(indexText);
      const signature = sign(null, message, key.privateKey);
      if (opts.tamper === 'signature') signature[0] = (signature[0] ?? 0) ^ 1;
      const served =
        opts.tamper === 'index' ? indexText.replace(/"sequence":(\d+)/, '"sequence":$1 ') : indexText;
      const bytes = Buffer.from(
        JSON.stringify({
          format: 1,
          keyId: key.keyId,
          signature: signature.toString('base64'),
          index: served,
        }),
      );
      files.set(opts.path ?? '/registry.json', bytes);
      extraHeaders.delete(opts.path ?? '/registry.json');
      return bytes;
    },
    serve(path, bytes, headers = {}) {
      files.set(path, typeof bytes === 'string' ? Buffer.from(bytes) : bytes);
      extraHeaders.set(path, headers);
    },
    delay(ms) {
      delayMs = ms;
    },
    redirect(path, to) {
      redirects.set(path, to);
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

/** A valid list (`format: 1`) of one driver with two versions, artifacts at `origin`, for `now`. */
export function sampleIndex(
  origin: string,
  opts: { sequence?: number; now?: Date; expiresInDays?: number; minAppVersion?: string | null } = {},
): Record<string, unknown> {
  const now = opts.now ?? new Date('2026-11-01T00:00:00Z');
  const expires = new Date(now.getTime() + (opts.expiresInDays ?? 90) * 24 * 60 * 60 * 1000);
  const artifact = (version: string, platform: string) => ({
    platform,
    url: `${origin}/octocat/suite-driver-csv/releases/download/v${version}/csv-files-${version}-${platform}.suitedriver`,
    sha256: 'a'.repeat(64),
    size: 1234567,
  });
  const version = (v: string) => ({
    version: v,
    protocol: '1.0',
    publishedAt: now.toISOString(),
    minAppVersion: null,
    manifestSha256: 'b'.repeat(64),
    claims: {
      engines: [{ engine: 'csv', displayName: 'CSV files' }],
      urlSchemes: [],
      fileExtensions: ['csv'],
      features: [],
    },
    artifacts: [artifact(v, 'darwin-arm64'), artifact(v, 'linux-x64'), artifact(v, 'win32-x64')],
    conformance: null,
  });
  return {
    format: 1,
    sequence: opts.sequence ?? 42,
    generatedAt: now.toISOString(),
    expiresAt: expires.toISOString(),
    minAppVersion: opts.minAppVersion ?? null,
    plugins: [
      {
        id: 'csv-files',
        kind: 'driver',
        name: 'CSV files',
        description: 'A folder of CSV files as a database.',
        publisher: { github: 'octocat', githubId: 583231, name: 'The Octocat' },
        license: 'MIT',
        repository: 'https://github.com/octocat/suite-driver-csv',
        versions: [version('0.1.0'), version('0.2.0')],
      },
    ],
    revoked: [],
  };
}

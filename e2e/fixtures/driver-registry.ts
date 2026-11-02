import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

// The plugin manager's e2e (WP 5.2 PR 8): a driver registry on loopback and drivers packed for it. Self-contained,
// since Playwright doesn't load the core's TypeScript test fixtures: the list is signed as the core verifies it (the
// prefix below is core/src/plugins/registry/signature.ts's REGISTRY_PREFIX), and each driver is a csv-files manifest
// (captured from 5.1's fake driver) with a stub binary, packed with `driver:pack`. The stub never runs: these tests
// install, list, update, roll back and uninstall, and connecting is the unit and integration tests' job.

export const PLATFORM = `${process.platform}-${process.arch}`;
const REGISTRY_PREFIX = 'suite-driver-registry/index/v1\n';
const MANIFEST = path.join(__dirname, 'drivers', 'csv-files.manifest.json');

export interface PackedDriver {
  file: string;
  bytes: Buffer;
  sha256: string;
  manifestSha256: string;
  claims: {
    engines: { engine: string; displayName: string }[];
    urlSchemes: string[];
    fileExtensions: string[];
    features: string[];
  };
}

/** csv-files at `version` (a stub binary saying `stub`), packed for this platform. */
export async function packCsvDriver(version: string, stub = 'stub'): Promise<PackedDriver> {
  const stage = mkdtempSync(path.join(tmpdir(), 'suite-e2e-driver-'));
  const dir = path.join(stage, 'csv-files');
  mkdirSync(path.join(dir, 'bin'), { recursive: true });
  const binary = Buffer.from(`#!/bin/sh\n# ${stub}\nexit 1\n`);
  writeFileSync(path.join(dir, 'bin', 'driver'), binary);
  chmodSync(path.join(dir, 'bin', 'driver'), 0o755);
  const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8')) as {
    version: string;
    binaries: Record<string, { path: string; sha256: string }>;
    engines: {
      info: {
        engine: string;
        displayName: string;
        urlSchemes: string[];
        fileExtensions: string[];
        capabilities: { features?: string[] };
      };
    }[];
  };
  manifest.version = version;
  manifest.binaries = {
    [PLATFORM]: { path: 'bin/driver', sha256: createHash('sha256').update(binary).digest('hex') },
  };
  const manifestText = JSON.stringify(manifest, null, 2);
  writeFileSync(path.join(dir, 'suite-driver.json'), manifestText);
  const file = path.join(stage, `csv-files-${version}.suitedriver`);
  // An ES module with top-level await: imported, not required, from the e2e's CommonJS.
  const { packDriver } = (await import('../../scripts/driver-pack.mjs')) as {
    packDriver(folder: string, out: string, platform: string): Promise<{ sha256: string; size: number }>;
  };
  const { sha256 } = await packDriver(dir, file, PLATFORM);
  const sorted = (items: string[]) => [...new Set(items)].sort();
  return {
    file,
    bytes: readFileSync(file),
    sha256,
    manifestSha256: createHash('sha256').update(manifestText).digest('hex'),
    claims: {
      engines: manifest.engines.map(({ info }) => ({ engine: info.engine, displayName: info.displayName })),
      urlSchemes: sorted(manifest.engines.flatMap(({ info }) => info.urlSchemes)),
      fileExtensions: sorted(manifest.engines.flatMap(({ info }) => info.fileExtensions)),
      features: sorted(manifest.engines.flatMap(({ info }) => info.capabilities.features ?? [])),
    },
  };
}

export interface DriverRegistry {
  origin: string;
  url: string;
  /** The signing key, as the test build takes it (SUITE_TEST_REGISTRY_KEY): base64 of its 32 raw bytes. */
  publicKey: string;
  requests: { method: string; path: string }[];
  /** Signs and serves a list holding csv-files at each of `drivers`' versions, with `revoked` versions withdrawn. */
  publish(drivers: Record<string, PackedDriver>, revoked?: string[]): void;
  serve(urlPath: string, bytes: Uint8Array): void;
  artifactPath(version: string): string;
  close(): Promise<void>;
}

export async function startDriverRegistry(): Promise<DriverRegistry> {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const keyId = createHash('sha256').update(raw).digest('hex').slice(0, 16);
  const files = new Map<string, Uint8Array>();
  const requests: { method: string; path: string }[] = [];
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method ?? 'GET', path: req.url ?? '' });
    const body = files.get(req.url ?? '');
    if (!body) return void res.writeHead(404).end();
    res.writeHead(200, { 'content-length': body.byteLength }).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const artifactPath = (version: string) =>
    `/octocat/suite-driver-csv/releases/download/v${version}/csv-files-${version}-${PLATFORM}.suitedriver`;
  let sequence = 1;
  return {
    origin,
    url: `${origin}/registry.json`,
    publicKey: raw.toString('base64'),
    requests,
    artifactPath,
    publish(drivers, revoked = []) {
      const now = new Date();
      const index = {
        format: 1,
        sequence: sequence++,
        generatedAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString(),
        minAppVersion: null,
        plugins: [
          {
            id: 'csv-files',
            kind: 'driver',
            name: 'CSV files',
            description: 'A folder of CSV files as a database.',
            publisher: { github: 'octocat', githubId: 583231, name: 'The Octocat' },
            license: 'MIT',
            repository: 'https://github.com/octocat/suite-driver-csv',
            versions: Object.entries(drivers).map(([version, driver]) => ({
              version,
              protocol: '1.0',
              publishedAt: now.toISOString(),
              minAppVersion: null,
              manifestSha256: driver.manifestSha256,
              claims: driver.claims,
              artifacts: [
                {
                  platform: PLATFORM,
                  url: `${origin}${artifactPath(version)}`,
                  sha256: driver.sha256,
                  size: driver.bytes.length,
                },
              ],
              conformance: null,
            })),
          },
        ],
        revoked:
          revoked.length === 0
            ? []
            : [
                {
                  id: 'csv-files',
                  versions: revoked,
                  reason: 'Withdrawn by the e2e.',
                  revokedAt: now.toISOString(),
                },
              ],
      };
      const indexText = JSON.stringify(index);
      const signature = sign(null, Buffer.from(REGISTRY_PREFIX + indexText, 'utf8'), privateKey);
      files.set(
        '/registry.json',
        Buffer.from(
          JSON.stringify({ format: 1, keyId, signature: signature.toString('base64'), index: indexText }),
        ),
      );
    },
    serve(urlPath, bytes) {
      files.set(urlPath, bytes);
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

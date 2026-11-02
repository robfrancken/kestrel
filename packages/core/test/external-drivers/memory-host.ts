import { DRIVER_FEATURES, type DriverCapabilities, type DriverInfo } from '@suite/contracts';
import { FAKE_DIALECT_PROFILE } from '@suite/driver-api';
import {
  DriverManifestSchema,
  EXTERNAL_DRIVER_FEATURES,
  type DialectProfile,
  type DriverManifest,
  type ProtocolTransport,
} from '@suite/driver-api/protocol';

import type { DriverHostHandle } from '#core/external-drivers/adapter/descriptor';
import { createProtocolClient, type ProtocolClient } from '#core/external-drivers/client';
import { createSecretSet } from '#core/external-drivers/secrets';

// A driver host over one transport, for the adapter's tests (WP 5.1 PR 2, plan §3.4.1): the client and its handshake,
// the secret set, and every violation it reported. PR 6's DriverHost does the same over a child's pipes.

export interface MemoryHost extends DriverHostHandle {
  violations: string[];
  /** The client, once `client()` made it. */
  current: ProtocolClient | null;
  /** The driver's name and version from its handshake, as the host keeps them for its logs. */
  driver: { name: string; version: string } | null;
}

export function memoryHost(transport: ProtocolTransport, manifest: DriverManifest): MemoryHost {
  const secrets = createSecretSet();
  const violations: string[] = [];
  let ready: Promise<ProtocolClient> | null = null;
  const bulk = new Map<string, boolean>();
  const host: MemoryHost = {
    violations,
    current: null,
    driver: null,
    secrets,
    state: () => ({ unavailable: null }),
    bulkTables: (engine) => bulk.get(engine) ?? false,
    client() {
      ready ??= (async () => {
        const client = createProtocolClient(transport, {
          redact: secrets.redact,
          onViolation: (reason) => violations.push(reason),
        });
        host.current = client;
        const { engines, driver } = await client.initialize(
          manifest.engines.map((engine) => engine.info.engine),
        );
        host.driver = driver;
        for (const engine of engines) bulk.set(engine.id, engine.bulkTables);
        return client;
      })();
      return ready;
    },
  };
  return host;
}

/** The capabilities protocol 1.0 carries of a built-in-style set: no backup, no security, protocol features only. */
export function externalCapabilities(capabilities: DriverCapabilities): DriverCapabilities {
  const rest = { ...capabilities };
  delete rest.security;
  return {
    ...rest,
    backup: null,
    features: (capabilities.features ?? []).filter((feature) =>
      (EXTERNAL_DRIVER_FEATURES as readonly string[]).includes(feature),
    ),
  };
}

/** A manifest serving `info`'s engine with `profile` (the fake's by default), checked as discovery checks one. */
export function manifestFor(
  info: Pick<DriverInfo, 'engine' | 'displayName' | 'capabilities'> & Partial<DriverInfo>,
  profile: DialectProfile = FAKE_DIALECT_PROFILE,
): DriverManifest {
  return DriverManifestSchema.parse({
    manifest: 1,
    id: `${info.engine}-driver`,
    name: `${info.displayName} driver`,
    version: '0.1.0',
    protocol: '1.0',
    license: 'MIT',
    repository: 'https://example.com/driver',
    binaries: { 'linux-x64': { path: 'bin/driver', sha256: '0'.repeat(64) } },
    engines: [
      {
        info: {
          engine: info.engine,
          displayName: info.displayName,
          defaultPort: info.defaultPort ?? null,
          fields: info.fields ?? [
            { key: 'host', label: 'Host', kind: 'text', required: false, group: 'main' },
            { key: 'port', label: 'Port', kind: 'number', required: false, group: 'main' },
            { key: 'database', label: 'Database', kind: 'text', required: false, group: 'main' },
            { key: 'user', label: 'User', kind: 'text', required: false, group: 'main' },
            { key: 'password', label: 'Password', kind: 'password', required: false, group: 'main' },
            { key: 'options.mode', label: 'Mode', kind: 'text', required: false, group: 'advanced' },
          ],
          capabilities: externalCapabilities(info.capabilities),
          urlSchemes: info.urlSchemes ?? [info.engine],
          fileExtensions: info.fileExtensions ?? [],
        },
        profile,
      },
    ],
  });
}

/** Every feature protocol 1.0 carries, for a scripted driver's manifest. */
export const ALL_EXTERNAL_FEATURES = DRIVER_FEATURES.filter((feature) =>
  (EXTERNAL_DRIVER_FEATURES as readonly string[]).includes(feature),
);

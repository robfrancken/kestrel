import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createFakeDriver, type ConnectParams } from '@suite/driver-api';
import { afterEach, describe, expect, it } from 'vitest';

import { loadExternalDrivers, type ExternalDrivers } from '#core/external-drivers';
import { createDriverRegistry } from '#core/server/drivers';
import { installFakeDriver } from '../external-drivers/fixtures/install-fake';

// WP 5.2 PR 7 (plan §3.5): external drivers change while the core runs. The registry swaps their descriptors at once;
// discovery runs again, keeping each unchanged driver's host and stopping the others; one driver can be stopped alone.

const quiet = {
  warn: () => undefined,
  info: () => undefined,
  error: () => undefined,
  debug: () => undefined,
};
const dirs: string[] = [];
const loadedSets: ExternalDrivers[] = [];
afterEach(async () => {
  for (const external of loadedSets.splice(0)) await external.stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-reload-'));
  dirs.push(dir);
  return dir;
};
const load = (dataDir: string, trust?: Parameters<typeof loadExternalDrivers>[0]['trust']) => {
  const external = loadExternalDrivers({ dataDir, builtins: [], logger: quiet, ...(trust ? { trust } : {}) });
  loadedSets.push(external);
  return external;
};

const params: ConnectParams = {
  host: null,
  port: null,
  socketPath: null,
  user: 'tester',
  password: null,
  database: null,
  file: null,
  ssl: { mode: 'disable', ca: null, cert: null, key: null, servername: null },
  options: {},
  readOnly: false,
  applicationName: 'test',
  connectTimeoutMs: 10_000,
  statementTimeoutMs: null,
};

/** A fake descriptor for `engine` that claims only its own URL scheme. */
const fakeDescriptor = (engine: string) => {
  const { descriptor } = createFakeDriver({ engine });
  return { ...descriptor, info: { ...descriptor.info, urlSchemes: [engine], fileExtensions: [] } };
};

describe('setExternal', () => {
  it('replaces the external descriptors at once and keeps the built-ins', () => {
    const builtin = fakeDescriptor('builtin');
    const one = fakeDescriptor('one');
    const two = fakeDescriptor('two');
    const registry = createDriverRegistry([builtin], [one]);
    expect(registry.list().map((d) => d.engine)).toEqual(['builtin', 'one']);
    registry.setExternal([two]);
    expect(registry.list().map((d) => d.engine)).toEqual(['builtin', 'two']);
    expect(() => registry.get('one')).toThrow(expect.objectContaining({ code: 'UNSUPPORTED' }) as Error);
  });

  it('refuses an external descriptor that takes a built-in engine, and keeps the descriptors it had', () => {
    const builtin = fakeDescriptor('builtin');
    const registry = createDriverRegistry([builtin]);
    expect(() => registry.setExternal([fakeDescriptor('builtin')])).toThrow(
      expect.objectContaining({ code: 'INTERNAL' }) as Error,
    );
    expect(registry.get('builtin')).toBe(builtin);
  });
});

describe('reload and stopDriver', () => {
  it('keeps an unchanged driver’s descriptors, and moves to a newer version', async () => {
    const dataDir = temp();
    await installFakeDriver(dataDir, { version: '0.1.0' });
    const external = load(dataDir);
    const [first] = external.descriptors;
    expect(first?.info.engine).toBe('fake');
    expect(await external.reload()).toEqual([first]);
    await installFakeDriver(dataDir, { version: '0.2.0' });
    const [next] = await external.reload();
    expect(next).not.toBe(first);
    expect(external.descriptors).toEqual([next]);
  });

  it('asks trust at each discovery: a version it no longer trusts is listed unavailable', async () => {
    const dataDir = temp();
    await installFakeDriver(dataDir);
    let trusted = true;
    const external = load(dataDir, () =>
      trusted ? { ok: true } : { ok: false, reason: 'revoked', message: 'Revoked by the registry.' },
    );
    expect(external.descriptors[0]?.info.unavailable ?? null).toBeNull();
    trusted = false;
    const [after] = await external.reload();
    expect(after?.info.unavailable).toMatchObject({ reason: 'revoked' });
  });

  it('stopDriver stops a running driver and awaits it; reload stops a host it replaced', async () => {
    const dataDir = temp();
    await installFakeDriver(dataDir, { version: '0.1.0' });
    const external = load(dataDir);
    const session = await external.descriptors[0]!.connect(params, new AbortController().signal);
    expect(session.isAlive()).toBe(true);
    await external.stopDriver('fake-driver');
    expect(session.isAlive()).toBe(false);
    const again = await external.descriptors[0]!.connect(params, new AbortController().signal);
    await installFakeDriver(dataDir, { version: '0.2.0' });
    await external.reload();
    expect(again.isAlive()).toBe(false);
  });
});

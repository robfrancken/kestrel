import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { suiteError, type ConfirmationRequired, type Snapshot, type SnapshotPlan } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { seededDigest, seededStore } from '#core/applets/sites/branches/seeded';
import { runEngine, takeSeeded, type EngineRun } from '#core/applets/sites/branches/snapshots';
import type { Prepared } from '#core/snapshots/service';

// Capture and snapshot design §10.1 and Q15 (WP 13.19d): a branch's database steps through the snapshot engine run
// only while the engine would still do exactly what the approved plan showed, and never past a confirmation the plan
// didn't show; the seeded snapshot is best effort, and keeps the digest of the migrations it was seeded with.

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temp = () => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-seeded-')));
  dirs.push(dir);
  return dir;
};

const origin = { id: 'core', windowId: 'w1' };
const signal = () => new AbortController().signal;
const ID = '0192f3a4-7b2c-4d4e-8f90-00000000000a';
const STEPS: SnapshotPlan['steps'] = [{ title: 'Copy it', sql: 'CREATE DATABASE `x`', argv: null }];

const asks: ConfirmationRequired = {
  status: 'needsConfirmation',
  token: 'fresh-token',
  level: 'confirmDestructive',
  environment: 'local',
  connectionName: 'shop-local',
  statements: [],
  requireTypedName: false,
};

const made: Snapshot = {
  id: ID,
  kind: 'restorable',
  engine: 'mysql',
  connectionId: 'db-1',
  database: 'shop_feature_x',
  method: 'dump',
  label: null,
  origin: 'seeded',
  siteId: 'site-1',
  bytes: 1,
  createdAt: '2026-10-28T10:00:00.000Z',
};

/** An engine that plans `steps` with `confirmation`, recording what it was asked and each token it ran with. */
function engine(steps = STEPS, confirmation: ConfirmationRequired | null = null) {
  const tokens: (string | undefined)[] = [];
  const asked: unknown[] = [];
  const prepare = (action: unknown, options: unknown): Promise<Prepared> => {
    asked.push({ action, options });
    return Promise.resolve({
      plan: {
        action: 'create',
        target: null,
        steps,
        masking: [],
        checkByHand: [],
        estimateBytes: null,
        confirmation,
        warnings: [],
      },
      run: (token) => {
        tokens.push(token);
        return Promise.resolve(made);
      },
    });
  };
  return { prepare, tokens, asked };
}

const run = (patch: Partial<EngineRun> = {}): EngineRun => ({
  action: { action: 'restore', snapshotId: ID, into: { connectionId: 'db-1', database: 'shop_feature_x' } },
  newId: '0192f3a4-7b2c-4d4e-8f90-0000000000ff',
  made: 'user',
  title: 'Restore the seeded snapshot',
  steps: STEPS,
  confirm: false,
  typed: false,
  ...patch,
});

describe('an engine step', () => {
  it('runs with the id its plan chose while the engine would do exactly the steps shown', async () => {
    const fake = engine();
    await runEngine(fake.prepare, run(), 'site-1', origin, signal());
    expect(fake.asked).toEqual([
      { action: run().action, options: { newId: run().newId, made: 'user', siteId: 'site-1' } },
    ]);
    expect(fake.tokens).toEqual([undefined]);
  });

  it('refuses PREVIEW_REQUIRED, running nothing, once the steps differ from the plan’s', async () => {
    const fake = engine([{ ...STEPS[0]!, sql: 'CREATE DATABASE `y`' }]);
    await expect(runEngine(fake.prepare, run(), 'site-1', origin, signal())).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
    });
    expect(fake.tokens).toEqual([]);
  });

  it('confirms only what the plan showed the gate asking for, with the gate’s own token', async () => {
    const unshown = engine(STEPS, asks);
    await expect(runEngine(unshown.prepare, run(), 'site-1', origin, signal())).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
    });
    expect(unshown.tokens).toEqual([]);

    const shown = engine(STEPS, asks);
    await runEngine(shown.prepare, run({ confirm: true }), 'site-1', origin, signal());
    expect(shown.tokens).toEqual(['fresh-token']);
  });

  it('refuses when the gate now asks for a name typed that the plan didn’t (a team floor rose; #392, 6)', async () => {
    const typed = { ...asks, requireTypedName: true };
    const risen = engine(STEPS, typed);
    await expect(
      runEngine(risen.prepare, run({ confirm: true }), 'site-1', origin, signal()),
    ).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
    });
    expect(risen.tokens).toEqual([]);
    const shown = engine(STEPS, typed);
    await runEngine(shown.prepare, run({ confirm: true, typed: true }), 'site-1', origin, signal());
    expect(shown.tokens).toEqual(['fresh-token']);
  });
});

describe('the seeded snapshot', () => {
  const target = { connectionId: 'db-1', database: 'shop_feature_x' };

  it('is taken for the site after seeding, with the digest of the migrations it was seeded with', async () => {
    const fake = engine();
    const seeded = seededStore(temp());
    const skipped = await takeSeeded(
      { prepare: fake.prepare, seeded, digest: () => Promise.resolve('digest') },
      { siteId: 'site-1', target, siteRoot: '/w' },
      origin,
      signal(),
    );
    expect(skipped).toBeNull();
    expect(fake.asked).toEqual([
      {
        action: { action: 'create', ...target },
        options: { newId: expect.any(String) as string, made: 'seeded', siteId: 'site-1' },
      },
    ]);
    expect(await seeded.read(ID)).toBe('digest');
  });

  it('is skipped with its reason, never confirmed, when the gate asks; and when it fails', async () => {
    const seeded = seededStore(temp());
    const deps = (prepare: ReturnType<typeof engine>['prepare']) => ({
      prepare,
      seeded,
      digest: () => Promise.resolve('digest'),
    });
    const input = { siteId: 'site-1', target, siteRoot: '/w' };
    const gated = engine(STEPS, asks);
    expect(await takeSeeded(deps(gated.prepare), input, origin, signal())).toMatch(/safety gate/i);
    expect(gated.tokens).toEqual([]);

    const full = () => Promise.reject(suiteError('INVALID_INPUT', 'This snapshot would pass the 10 GiB'));
    expect(await takeSeeded(deps(full), input, origin, signal())).toMatch(/10 GiB/);
    expect(
      await takeSeeded(
        { ...deps(engine().prepare), digest: () => Promise.resolve(null) },
        input,
        origin,
        signal(),
      ),
    ).toMatch(/couldn’t be read/i);
    expect(await seeded.read(ID)).toBeNull();

    const cancelled = () => Promise.reject(suiteError('CANCELLED', 'Cancelled'));
    await expect(takeSeeded(deps(cancelled), input, origin, signal())).rejects.toMatchObject({
      code: 'CANCELLED',
    });
  });
});

describe('the seeded digest', () => {
  function app(
    files: Record<string, string>,
    more: { seeders?: Record<string, string>; lock?: string } = {},
  ) {
    const root = temp();
    const folder = path.join(root, 'database', 'migrations');
    mkdirSync(folder, { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(folder, name), text);
    const seeders = path.join(root, 'database', 'seeders');
    mkdirSync(seeders, { recursive: true });
    for (const [name, text] of Object.entries(more.seeders ?? { 'DatabaseSeeder.php': 'seed' }))
      writeFileSync(path.join(seeders, name), text);
    if (more.lock !== undefined) writeFileSync(path.join(root, 'composer.lock'), more.lock);
    return { root, folder };
  }

  it('changes with the seeders and composer.lock, whose packages bring migrations of their own (#392, 5)', async () => {
    const files = { 'a.php': 'a' };
    const digest = await seededDigest(app(files, { lock: '{"packages":[]}' }).root);
    expect(await seededDigest(app(files, { lock: '{"packages":[]}' }).root)).toBe(digest);
    expect(await seededDigest(app(files, { lock: '{"packages":[{"name":"x"}]}' }).root)).not.toBe(digest);
    expect(
      await seededDigest(
        app(files, { lock: '{"packages":[]}', seeders: { 'DatabaseSeeder.php': 'more' } }).root,
      ),
    ).not.toBe(digest);
  });

  it('is the same for the same files, and changes with a name, a content or a new file', async () => {
    const files = {
      '2026_01_01_000000_create_users.php': 'users',
      '2026_01_02_000000_create_orders.php': 'orders',
    };
    const digest = await seededDigest(app(files).root);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(await seededDigest(app(files).root)).toBe(digest);
    expect(
      await seededDigest(app({ ...files, '2026_01_02_000000_create_orders.php': 'orders!' }).root),
    ).not.toBe(digest);
    expect(await seededDigest(app({ ...files, '2026_01_03_000000_add.php': 'add' }).root)).not.toBe(digest);
  });

  it('can’t be read through a link, a folder that is a link, or a file too big to read', async () => {
    const linked = app({ 'a.php': 'a' });
    symlinkSync(path.join(linked.folder, 'a.php'), path.join(linked.folder, 'b.php'));
    expect(await seededDigest(linked.root)).toBeNull();

    const outside = app({ 'a.php': 'a' });
    const root = temp();
    mkdirSync(path.join(root, 'database'));
    symlinkSync(outside.folder, path.join(root, 'database', 'migrations'));
    expect(await seededDigest(root)).toBeNull();

    expect(await seededDigest(app({ 'big.php': 'x'.repeat(1024 * 1024 + 1) }).root)).toBeNull();
  });
});

describe('the seeded store', () => {
  it('keeps each digest by its snapshot’s id, 0600 in a 0700 folder, and forgets the ones no longer kept', async () => {
    const dataDir = temp();
    const seeded = seededStore(dataDir);
    const other = '0192f3a4-7b2c-4d4e-8f90-00000000000b';
    await seeded.write(other, 'old', new Set([other]));
    await seeded.write(ID, 'new', new Set([ID]));

    expect(await seeded.read(ID)).toBe('new');
    expect(await seeded.read(other)).toBeNull();
    const folder = path.join(dataDir, 'sites', 'seeded');
    expect(readdirSync(folder)).toEqual([`${ID}.json`]);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(statSync(path.join(folder, `${ID}.json`)).mode & 0o777).toBe(0o600);
    await seeded.remove(ID);
    expect(await seeded.read(ID)).toBeNull();
  });

  it('refuses an id that isn’t a snapshot’s', async () => {
    const seeded = seededStore(temp());
    await expect(seeded.write('../escape', 'x', new Set())).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(await seeded.read('../escape')).toBeNull();
  });
});

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { ConnectionFromEnvSchema } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { connectionFromEnv, connectionFromProjectEnv, withEnvPassword } from '#core/importers/site-env';
import { createDriverRegistry, loadBuiltinDrivers } from '#core/server/drivers';
import type { CoreServices } from '#core/services';
import type { SiteRecord } from '#core/store/types';

// B7 (2.72.0; WP 13.23): a {applet.database} connection form filled from a site's `.env`, read in the core. The
// password never leaves it: the form carries a keyed check, and a save or test reads `.env` again and uses the
// password only while it matches. A `${VAR}` reference is left blank with a note; an SQLite file must be inside the
// site's folder; `.env` itself is never read through a link.

const drivers = createDriverRegistry(loadBuiltinDrivers());
const PASSWORD = 's3cr3t-Pa$$word';

let dir = '';
let sites: Map<string, SiteRecord>;
const LOCAL_AND_STAGING = [
  { key: 'local', name: 'Local', tag: 'local' },
  { key: 'staging', name: 'Staging', tag: 'staging' },
];
let project = { id: 'p1', rootPath: '', data: { name: 'Shop', environments: LOCAL_AND_STAGING } };
const services = () =>
  ({
    drivers,
    store: {
      sites: { get: (id: string) => sites.get(id) ?? null },
      projects: { get: (id: string) => (id === project.id ? project : null) },
    },
  }) as unknown as Pick<CoreServices, 'store' | 'drivers'>;

/** A site at `<dir>/<name>` whose `.env` is `env`, in p1's `environmentKey` (none: in no Project). */
function site(name: string, env: string | null, environmentKey: string | null = 'local'): string {
  const rootPath = path.join(dir, name);
  mkdirSync(rootPath, { recursive: true });
  if (env !== null) writeFileSync(path.join(rootPath, '.env'), env);
  sites.set(name, {
    id: name,
    name,
    slug: name,
    rootPath,
    projectId: environmentKey === null ? null : project.id,
    environmentKey,
    phpSetting: '',
    processes: {},
    branch: null,
    createdAt: '',
    updatedAt: '',
  });
  return name;
}

const LARAVEL = [
  'APP_NAME=Shop',
  'APP_KEY=base64:aaaa',
  'DB_CONNECTION=mysql',
  'DB_HOST=127.0.0.1',
  'DB_PORT=3306',
  'DB_DATABASE=shop',
  'DB_USERNAME=shop',
  `DB_PASSWORD="${PASSWORD}"`,
].join('\n');

describe('a connection form from a site’s .env', () => {
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-site-env-')));
    sites = new Map();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('fills the form from Laravel’s DB_* keys, linked to the site’s environment, the password left in the core', async () => {
    const form = await connectionFromEnv(services(), site('shop', LARAVEL, 'staging'));
    expect(ConnectionFromEnvSchema.parse(form)).toEqual(form);
    expect(form.draft).toMatchObject({
      name: 'shop',
      engine: 'mysql',
      host: '127.0.0.1',
      port: 3306,
      database: 'shop',
      user: 'shop',
      environment: 'staging',
    });
    expect(form).toMatchObject({
      from: 'laravel',
      notes: [],
      link: { projectId: 'p1', environmentKey: 'staging', tag: 'staging' },
    });
    expect(form.passwordFrom).toMatchObject({ kind: 'env', siteId: 'shop' });
    expect(JSON.stringify(form)).not.toContain(PASSWORD);
    expect(form.passwordFrom!.check).not.toContain(PASSWORD);

    // Save and test read it again: the password goes into the draft's secrets in the core, never the window's.
    const draft = form.draft;
    expect(await withEnvPassword(services(), draft, form.passwordFrom!)).toMatchObject({
      secrets: { dbPassword: PASSWORD },
    });
    expect(await withEnvPassword(services(), draft, undefined)).toBe(draft);
  });

  it('is envChanged once the password in .env is another, or gone, or the check isn’t the core’s', async () => {
    const id = site('shop', LARAVEL);
    const form = await connectionFromEnv(services(), id);
    const draft = form.draft;
    const changed = { code: 'INVALID_INPUT', data: { reason: 'envChanged' } };
    await expect(
      withEnvPassword(services(), draft, { ...form.passwordFrom!, check: 'A'.repeat(43) }),
    ).rejects.toMatchObject(changed);
    writeFileSync(path.join(dir, 'shop', '.env'), LARAVEL.replace(PASSWORD, 'another'));
    await expect(withEnvPassword(services(), draft, form.passwordFrom!)).rejects.toMatchObject(changed);
    rmSync(path.join(dir, 'shop', '.env'));
    await expect(withEnvPassword(services(), draft, form.passwordFrom!)).rejects.toMatchObject(changed);
  });

  it('leaves a ${VAR} reference, a bad port and an empty password blank, each with a note where one is due', async () => {
    const form = await connectionFromEnv(
      services(),
      site(
        'refs',
        [
          'DB_CONNECTION=pgsql',
          'DB_HOST=${DB_HOST_FROM_CI}',
          'DB_PORT=99999',
          'DB_DATABASE=app',
          'DB_USERNAME=app',
          'DB_PASSWORD=${SECRET}',
        ].join('\n'),
      ),
    );
    expect(form.draft).toMatchObject({ engine: 'postgres', host: null, port: null, database: 'app' });
    expect(form.notes).toEqual([
      { field: 'host', note: 'reference' },
      { field: 'port', note: 'invalid' },
      { field: 'password', note: 'reference' },
    ]);
    expect(form.passwordFrom).toBeNull();
    const empty = await connectionFromEnv(services(), site('empty', 'DB_CONNECTION=mysql\nDB_PASSWORD=\n'));
    expect(empty).toMatchObject({ passwordFrom: null, notes: [] });
  });

  it('reads DATABASE_URL when there are no DB_* keys, through the engine’s own parser', async () => {
    const form = await connectionFromEnv(
      services(),
      site('url', `DATABASE_URL="postgresql://app:${encodeURIComponent(PASSWORD)}@db.local:5433/app"`, null),
    );
    expect(form).toMatchObject({
      from: 'databaseUrl',
      link: null,
      draft: {
        engine: 'postgres',
        host: 'db.local',
        port: 5433,
        database: 'app',
        user: 'app',
        environment: 'local',
      },
    });
    expect(JSON.stringify(form)).not.toContain('s3cr3t');
    expect(await withEnvPassword(services(), form.draft, form.passwordFrom!)).toMatchObject({
      secrets: { dbPassword: PASSWORD },
    });
  });

  it('takes an SQLite file only inside the site’s folder, Laravel’s default when none is named', async () => {
    const folder = site('lite', 'DB_CONNECTION=sqlite\n');
    mkdirSync(path.join(dir, 'lite', 'database'));
    expect((await connectionFromEnv(services(), folder)).draft).toMatchObject({
      engine: 'sqlite',
      file: path.join(dir, 'lite', 'database', 'database.sqlite'),
    });
    const outside = { code: 'INVALID_INPUT', data: { reason: 'envOutsideFolder' } };
    await expect(
      connectionFromEnv(services(), site('up', 'DB_CONNECTION=sqlite\nDB_DATABASE=../elsewhere.sqlite\n')),
    ).rejects.toMatchObject(outside);
    writeFileSync(path.join(dir, 'secret.sqlite'), '');
    mkdirSync(path.join(dir, 'linked'));
    symlinkSync(path.join(dir, 'secret.sqlite'), path.join(dir, 'linked', 'app.sqlite'));
    await expect(
      connectionFromEnv(services(), site('linked', 'DB_CONNECTION=sqlite\nDB_DATABASE=app.sqlite\n')),
    ).rejects.toMatchObject(outside);
  });

  it('refuses a missing or linked .env, no database, and a driver it can’t connect to', async () => {
    const refused = (reason: string) => ({ code: 'INVALID_INPUT', data: { reason } });
    await expect(connectionFromEnv(services(), site('none', null))).rejects.toMatchObject(
      refused('envMissing'),
    );
    writeFileSync(path.join(dir, 'outside.env'), LARAVEL);
    site('link', null);
    symlinkSync(path.join(dir, 'outside.env'), path.join(dir, 'link', '.env'));
    await expect(connectionFromEnv(services(), 'link')).rejects.toMatchObject(refused('envMissing'));
    await expect(connectionFromEnv(services(), site('nodb', 'APP_NAME=x\n'))).rejects.toMatchObject(
      refused('envNoDatabase'),
    );
    await expect(
      connectionFromEnv(services(), site('mssql', 'DB_CONNECTION=sqlsrv\n')),
    ).rejects.toMatchObject(refused('envUnsupported'));
    await expect(connectionFromEnv(services(), 'nowhere')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

// 2.84.0: the same form from a Project's root `.env`, from the Project page's notice. It is named after the Project and
// linked to its Local environment (else its first that isn't production); its password stays in the core the same way,
// with a check of its own that a site's can't stand in for.
describe('a connection form from a Project’s .env', () => {
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-project-env-')));
    sites = new Map();
    project = {
      id: 'p1',
      rootPath: path.join(dir, 'shop'),
      data: { name: 'Shop', environments: LOCAL_AND_STAGING },
    };
    mkdirSync(project.rootPath, { recursive: true });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const env = (text: string) => writeFileSync(path.join(project.rootPath, '.env'), text);

  it('fills the form from the Project root’s .env, linked to its Local environment, the password left in the core', async () => {
    env(LARAVEL);
    const form = await connectionFromProjectEnv(services(), 'p1');
    expect(ConnectionFromEnvSchema.parse(form)).toEqual(form);
    expect(form.draft).toMatchObject({
      name: 'Shop',
      engine: 'mysql',
      host: '127.0.0.1',
      port: 3306,
      database: 'shop',
      user: 'shop',
      environment: 'local',
    });
    expect(form).toMatchObject({
      from: 'laravel',
      notes: [],
      link: { projectId: 'p1', environmentKey: 'local', tag: 'local' },
    });
    expect(form.passwordFrom).toMatchObject({ kind: 'projectEnv', projectId: 'p1' });
    expect(JSON.stringify(form)).not.toContain(PASSWORD);
    expect(await withEnvPassword(services(), form.draft, form.passwordFrom!)).toMatchObject({
      secrets: { dbPassword: PASSWORD },
    });
  });

  it('links to the first environment that isn’t production when there is no Local one, and to none without one', async () => {
    env(LARAVEL);
    project.data.environments = [
      { key: 'prod', name: 'Production', tag: 'production' },
      { key: 'stage', name: 'Staging', tag: 'staging' },
    ];
    expect((await connectionFromProjectEnv(services(), 'p1')).link).toEqual({
      projectId: 'p1',
      environmentKey: 'stage',
      tag: 'staging',
    });
    project.data.environments = [{ key: 'prod', name: 'Production', tag: 'production' }];
    const form = await connectionFromProjectEnv(services(), 'p1');
    expect(form.link).toBeNull();
    expect(form.draft.environment).toBe('local');
  });

  it('is envChanged once the password changes, and a site’s check never stands in for the Project’s', async () => {
    env(LARAVEL);
    const form = await connectionFromProjectEnv(services(), 'p1');
    const changed = { code: 'INVALID_INPUT', data: { reason: 'envChanged' } };
    const check = form.passwordFrom!.check;
    // A site in the same folder has its own check: neither stands in for the other.
    site('shop', LARAVEL);
    const siteForm = await connectionFromEnv(services(), 'shop');
    expect(siteForm.passwordFrom!.check).not.toBe(check);
    await expect(
      withEnvPassword(services(), form.draft, {
        kind: 'projectEnv',
        projectId: 'p1',
        check: siteForm.passwordFrom!.check,
      }),
    ).rejects.toMatchObject(changed);
    env(LARAVEL.replace(PASSWORD, 'another'));
    await expect(withEnvPassword(services(), form.draft, form.passwordFrom!)).rejects.toMatchObject(changed);
  });

  it('takes an SQLite file only inside the Project’s folder, and refuses no .env or an unknown Project', async () => {
    env('DB_CONNECTION=sqlite\n');
    expect((await connectionFromProjectEnv(services(), 'p1')).draft.file).toBe(
      path.join(project.rootPath, 'database', 'database.sqlite'),
    );
    env('DB_CONNECTION=sqlite\nDB_DATABASE=../elsewhere.sqlite\n');
    await expect(connectionFromProjectEnv(services(), 'p1')).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'envOutsideFolder' },
    });
    rmSync(path.join(project.rootPath, '.env'));
    await expect(connectionFromProjectEnv(services(), 'p1')).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'envMissing' },
    });
    await expect(connectionFromProjectEnv(services(), 'nowhere')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

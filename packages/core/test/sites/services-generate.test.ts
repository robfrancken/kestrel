import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { withBrand } from '@suite/brand';
import { suiteError, type Settings } from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { draftRecord } from '#core/applets/sites/records';
import { GENERATED_IMAGES, readGenerated } from '#core/applets/sites/services/generate';
import { envLines } from '#core/applets/sites/services/env-lines';
import { sitesServices, type ServicesDeps } from '#core/applets/sites/services/service';
import type { SiteRecord } from '#core/store/types';
import { CONFIG_HELP, fakeDocker, readyDocker, type FakeAnswer } from './fakes/docker';

// Local sites design §8 and plan §3.4 "Generated services" (WP 13.10b, SITES-12): a folder without a compose file gets
// MySQL, Postgres, Redis or Mailpit in {brand}'s own compose file under <dataDir>, never in the repository. Ports are
// on 127.0.0.1 and move past busy ones; the file holds no credentials and nothing from .env but a plain DB_DATABASE,
// which the box names before anything is written (Q3); the answer carries the .env lines to copy.

const DOCKER = '/usr/local/bin/docker';
const origin = { id: 1, windowId: 'w1' } as unknown as OriginPort;
const signal = new AbortController().signal;
const DOT_ENV_SECRET = 'hunter2-from-dot-env';
const KEYS = { accessKeyId: 'AKLOCALS3ABCDEFGHIJK', secretAccessKey: 'SecretKey'.padEnd(40, '0') };

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(
  options: {
    env?: string | null;
    busy?: number[];
    settings?: Partial<Settings>;
    answers?: Record<string, FakeAnswer>;
    /** `compose config`'s model of the generated file. */
    config?: unknown;
  } = {},
) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-generate-')));
  dirs.push(base);
  const root = path.join(base, 'shop');
  const dataDir = path.join(base, 'data');
  mkdirSync(root);
  const env =
    options.env === undefined
      ? `APP_KEY=base64:${DOT_ENV_SECRET}\nDB_DATABASE=shop_db\nDB_PASSWORD=${DOT_ENV_SECRET}\n`
      : options.env;
  if (env !== null) writeFileSync(path.join(root, '.env'), env);
  const docker = fakeDocker({
    ...readyDocker(),
    'compose config --help': { stdout: CONFIG_HELP },
    'compose config': { stdout: JSON.stringify(options.config ?? { services: {} }) },
    ...options.answers,
  });
  const main: SiteRecord = { ...draftRecord(root), id: 'site-1', name: 'My Shop', slug: 'my-shop' };
  const branch: SiteRecord = {
    ...draftRecord(path.join(base, 'shop.worktrees', 'feature-x')),
    id: 'branch-1',
    name: 'feature-x',
  };
  const busy = new Set(options.busy ?? []);
  const probe = vi.fn((port: number) => Promise.resolve(!busy.has(port)));
  const file = path.join(dataDir, 'sites', 'site-1', 'compose', 'compose.yaml');
  /** The generated file as each box saw it: null before the first add. */
  const seen: (string | null)[] = [];
  const approve = vi.fn<ServicesDeps['approve']>(() => {
    seen.push(existsSync(file) ? readFileSync(file, 'utf8') : null);
    return Promise.resolve();
  });
  const ensureKeys = vi.fn(() => {
    seen.push('keys made');
    return Promise.resolve(KEYS);
  });
  const deps: ServicesDeps = {
    dataDir,
    sites(siteId) {
      if (siteId === main.id) return { site: main, main };
      if (siteId === branch.id) return { site: branch, main };
      throw suiteError('NOT_FOUND', `Site ${siteId} not found`);
    },
    section: () => Promise.resolve(null),
    settings: () => ({
      'sites.containerRuntime': 'auto',
      'sites.stopOnQuit': true,
      'sites.basePort': 8200,
      'sites.routerPort': 8180,
      ...options.settings,
    }),
    locate: (tool) => (tool === 'docker' ? DOCKER : null),
    run: docker.run,
    detached: vi.fn(),
    approve,
    probe,
    s3Keys: { ensure: ensureKeys },
    logger: { warn: vi.fn() },
    now: () => 1_000_000,
    platform: process.platform,
  };
  return { root, dataDir, file, docker, approve, seen, probe, ensureKeys, services: sitesServices(deps) };
}

/** The file for MySQL on 3307 (3306 is busy) with database shop_db, and Mailpit on its own ports. */
const MYSQL_AND_MAILPIT = [
  withBrand(
    '# Written by {brand}: the site’s services, on 127.0.0.1 only and with no passwords. Adding services rewrites it.',
  ),
  'services:',
  `  "mysql": { "image": "${GENERATED_IMAGES.mysql}", "environment": { "MYSQL_ALLOW_EMPTY_PASSWORD": "yes", "MYSQL_DATABASE": "shop_db" }, "ports": ["127.0.0.1:3307:3306"], "volumes": ["mysql:/var/lib/mysql"] }`,
  `  "mailpit": { "image": "${GENERATED_IMAGES.mailpit}", "environment": { "MP_DATABASE": "/data/mailpit.db" }, "ports": ["127.0.0.1:1025:1025", "127.0.0.1:8025:8025"], "volumes": ["mailpit:/data"] }`,
  'volumes:',
  '  "mysql": {}',
  '  "mailpit": {}',
  '',
].join('\n');

describe('sites.services.add', () => {
  it('writes MySQL and Mailpit to {brand}’s own file, 0600, on 127.0.0.1 past a busy 3306, and returns the .env lines', async () => {
    const { file, approve, seen, services } = setup({ busy: [3306] });
    const added = await services.add('site-1', ['mailpit', 'mysql'], origin, signal);
    expect(seen).toEqual([null]);
    expect(readFileSync(file, 'utf8')).toBe(MYSQL_AND_MAILPIT);
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
    }
    expect(added.env).toEqual([
      { key: 'DB_CONNECTION', value: 'mysql' },
      { key: 'DB_HOST', value: '127.0.0.1' },
      { key: 'DB_PORT', value: '3307' },
      { key: 'DB_DATABASE', value: 'shop_db' },
      { key: 'DB_USERNAME', value: 'root' },
      { key: 'DB_PASSWORD', value: '' },
      { key: 'MAIL_MAILER', value: 'smtp' },
      { key: 'MAIL_HOST', value: '127.0.0.1' },
      { key: 'MAIL_PORT', value: '1025' },
    ]);
    // The box names every service, its image, its ports and the database, before the file is written.
    expect(approve).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'site-1' }),
      'provision',
      withBrand(
        `Add services for My Shop in {brand}’s own compose file, outside the repository and with no passwords: mysql (${GENERATED_IMAGES.mysql}) on 127.0.0.1:3307 with database shop_db; mailpit (${GENERATED_IMAGES.mailpit}) on 127.0.0.1:1025, 127.0.0.1:8025`,
      ),
      origin,
      signal,
    );
  });

  it('puts nothing from .env in the file but a plain DB_DATABASE, else names the database after the slug', async () => {
    const plain = setup();
    await plain.services.add('site-1', ['postgres'], origin, signal);
    const text = readFileSync(plain.file, 'utf8');
    expect(text).toContain('"POSTGRES_DB": "shop_db"');
    expect(text).toContain('"POSTGRES_HOST_AUTH_METHOD": "trust"');
    expect(text).not.toContain(DOT_ENV_SECRET);
    expect(text).not.toMatch(/PASSWORD/);

    for (const env of ['DB_DATABASE="shop db"\n', 'DB_DATABASE=${APP_NAME}\n', 'DB_DATABASE=\n', null]) {
      const other = setup({ env });
      const added = await other.services.add('site-1', ['mysql'], origin, signal);
      expect(readFileSync(other.file, 'utf8'), String(env)).toContain('"MYSQL_DATABASE": "my_shop"');
      expect(added.env).toContainEqual({ key: 'DB_DATABASE', value: 'my_shop' });
    }
  });

  it.skipIf(process.platform === 'win32')('never follows a .env that is a link', async () => {
    const { root, file, services } = setup({ env: null });
    const outside = path.join(path.dirname(root), 'elsewhere.env');
    writeFileSync(outside, 'DB_DATABASE=from_outside\n');
    symlinkSync(outside, path.join(root, '.env'));
    await services.add('site-1', ['mysql'], origin, signal);
    expect(readFileSync(file, 'utf8')).toContain('"MYSQL_DATABASE": "my_shop"');
  });

  it('keeps the earlier services and their ports when more are added, and answers only the new lines', async () => {
    const { file, services, approve, seen } = setup({ busy: [3306] });
    await services.add('site-1', ['mysql', 'mailpit'], origin, signal);
    const added = await services.add('site-1', ['redis'], origin, signal);
    expect(seen[1]).not.toContain('"redis"');
    expect(readGenerated(readFileSync(file, 'utf8'))).toEqual([
      { kind: 'mysql', ports: [{ published: 3307, target: 3306 }], database: 'shop_db' },
      { kind: 'redis', ports: [{ published: 6379, target: 6379 }], database: null },
      {
        kind: 'mailpit',
        ports: [
          { published: 1025, target: 1025 },
          { published: 8025, target: 8025 },
        ],
        database: null,
      },
    ]);
    expect(added.env).toEqual([
      { key: 'REDIS_HOST', value: '127.0.0.1' },
      { key: 'REDIS_PORT', value: '6379' },
    ]);
    expect(approve).toHaveBeenLastCalledWith(
      expect.anything(),
      'provision',
      expect.stringMatching(/: redis \(redis:[^)]+\) on 127\.0\.0\.1:6379$/),
      origin,
      signal,
    );
  });

  it('writes S3 storage as RustFS by digest, with the pair made once the box allowed it (B8, WP 13.25)', async () => {
    const { file, seen, ensureKeys, services } = setup();
    const added = await services.add('site-1', ['s3'], origin, signal);
    // The box first, then the pair: a declined box makes none.
    expect(seen).toEqual([null, 'keys made']);
    expect(ensureKeys).toHaveBeenCalledTimes(1);
    const text = readFileSync(file, 'utf8');
    expect(GENERATED_IMAGES.s3).toMatch(/^rustfs\/rustfs:1\.0\.5@sha256:[0-9a-f]{64}$/);
    expect(text).toContain(
      '# S3 storage signs with the key pair made for this computer: keep this file to yourself.',
    );
    expect(text).toContain(
      `  "s3": { "image": "${GENERATED_IMAGES.s3}", "environment": { "RUSTFS_ACCESS_KEY": "${KEYS.accessKeyId}", "RUSTFS_SECRET_KEY": "${KEYS.secretAccessKey}", "RUSTFS_CHECK_UPDATE": "false", "RUSTFS_CONSOLE_CORS_ALLOWED_ORIGINS": "" }, "ports": ["127.0.0.1:9000:9000", "127.0.0.1:9001:9001"], "volumes": ["s3:/data"] }`,
    );
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readGenerated(text)).toEqual([
      {
        kind: 's3',
        ports: [
          { published: 9000, target: 9000 },
          { published: 9001, target: 9001 },
        ],
        database: null,
      },
    ]);
    // The answer names the access key id and hides the secret key.
    expect(added.env).toContainEqual({ key: 'AWS_ACCESS_KEY_ID', value: KEYS.accessKeyId });
    expect(added.env).toContainEqual({ key: 'AWS_SECRET_ACCESS_KEY', value: '', hidden: true });
    expect(JSON.stringify(added)).not.toContain(KEYS.secretAccessKey);
  });

  it('keeps the pair in the file when it adds more services, and makes none without S3 storage', async () => {
    const { file, ensureKeys, services } = setup({ busy: [3306] });
    await services.add('site-1', ['mysql'], origin, signal);
    expect(ensureKeys).not.toHaveBeenCalled();
    await services.add('site-1', ['s3'], origin, signal);
    await services.add('site-1', ['redis'], origin, signal);
    expect(readFileSync(file, 'utf8')).toContain(`"RUSTFS_SECRET_KEY": "${KEYS.secretAccessKey}"`);
  });

  it('shows S3’s access key id and hides its secret key, which never leaves the core (B8, 2.78.0)', () => {
    expect(envLines('s3', 9000, null, 'AKLOCALS3ABCDEFGHIJK')).toEqual([
      { key: 'AWS_ACCESS_KEY_ID', value: 'AKLOCALS3ABCDEFGHIJK' },
      { key: 'AWS_SECRET_ACCESS_KEY', value: '', hidden: true },
      { key: 'AWS_DEFAULT_REGION', value: 'us-east-1' },
      { key: 'AWS_BUCKET', value: '' },
      { key: 'AWS_ENDPOINT', value: 'http://127.0.0.1:9000' },
      { key: 'AWS_USE_PATH_STYLE_ENDPOINT', value: 'true' },
    ]);
  });

  it('asks nothing and writes nothing for kinds the file has already', async () => {
    const { file, services, approve } = setup();
    await services.add('site-1', ['redis'], origin, signal);
    const before = readFileSync(file, 'utf8');
    expect((await services.add('site-1', ['redis'], origin, signal)).env).toEqual([]);
    expect(approve).toHaveBeenCalledTimes(1);
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('lists the generated file’s services afterwards, through its own -f', async () => {
    const { file, root, docker, services } = setup({
      config: {
        services: {
          mysql: {
            image: GENERATED_IMAGES.mysql,
            ports: [
              { mode: 'ingress', host_ip: '127.0.0.1', target: 3306, published: '3306', protocol: 'tcp' },
            ],
          },
        },
      },
    });
    const added = await services.add('site-1', ['mysql'], origin, signal);
    expect(added.services.source).toEqual({ kind: 'generated', file: 'compose.yaml', sail: false });
    expect(await services.list('site-1')).toMatchObject({
      source: { kind: 'generated', file: 'compose.yaml', sail: false },
      services: [
        {
          name: 'mysql',
          image: GENERATED_IMAGES.mysql,
          ports: [{ hostIp: '127.0.0.1', published: 3306, target: 3306, loopback: true }],
        },
      ],
      loopbackOnly: 'notNeeded',
    });
    const config = docker.calls.findLast(
      (call) => call.args.includes('config') && call.args.includes('json'),
    )!;
    expect(config.args).toEqual([
      'compose',
      '--ansi',
      'never',
      '-p',
      'sites-site-1',
      '--project-directory',
      root,
      '-f',
      file,
      'config',
      '--format',
      'json',
      '--no-env-resolution',
    ]);
  });

  it('moves past the basePort range, the router port and the ports other sites’ generated files take', async () => {
    const { dataDir, file, services, probe } = setup({
      settings: { 'sites.basePort': 1025, 'sites.routerPort': 6379 },
    });
    const other = path.join(dataDir, 'sites', 'site-2', 'compose');
    mkdirSync(other, { recursive: true });
    writeFileSync(
      path.join(other, 'compose.yaml'),
      'services:\n  "mysql": { "image": "mysql:8.4", "ports": ["127.0.0.1:3306:3306", "127.0.0.1:3307:3306"] }\n',
    );
    await services.add('site-1', ['mysql', 'redis', 'mailpit'], origin, signal);
    expect(readGenerated(readFileSync(file, 'utf8')).map((service) => service.ports)).toEqual([
      [{ published: 3308, target: 3306 }],
      [{ published: 6380, target: 6379 }],
      [
        // 1025 … 1824 is sites.basePort's range.
        { published: 1825, target: 1025 },
        { published: 8025, target: 8025 },
      ],
    ]);
    // Ports another site's file takes are never probed: they are its, running or not.
    expect(probe).not.toHaveBeenCalledWith(3306);
    expect(probe).not.toHaveBeenCalledWith(6379);
  });

  it('refuses when no port near the standard one is free, and writes nothing', async () => {
    const { file, services } = setup({ busy: Array.from({ length: 200 }, (_, i) => 6379 + i) });
    await expect(services.add('site-1', ['redis'], origin, signal)).rejects.toMatchObject({
      code: 'IO_ERROR',
      data: { reason: 'portInUse' },
    });
    expect(existsSync(file)).toBe(false);
  });

  it('writes nothing when the box is cancelled', async () => {
    const { file, services, approve } = setup();
    approve.mockImplementation(() => Promise.reject(suiteError('PROMPT_CANCELLED', 'Cancelled')));
    await expect(services.add('site-1', ['mysql'], origin, signal)).rejects.toMatchObject({
      code: 'PROMPT_CANCELLED',
    });
    expect(existsSync(file)).toBe(false);
  });

  it('refuses a folder with its own compose file, and a runtime that isn’t ready, before asking', async () => {
    const own = setup();
    writeFileSync(path.join(own.root, 'compose.yaml'), 'services:\n  db:\n    image: mysql:8.4\n');
    await expect(own.services.add('site-1', ['mysql'], origin, signal)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: 'My Shop has its own compose file, compose.yaml',
    });
    const down = setup({ answers: { info: { code: 1, stderr: 'Cannot connect' } } });
    await expect(down.services.add('site-1', ['mysql'], origin, signal)).rejects.toMatchObject({
      code: 'IO_ERROR',
      data: { reason: 'containerRuntimeDown' },
    });
    for (const { approve, file } of [own, down]) {
      expect(approve).not.toHaveBeenCalled();
      expect(existsSync(file)).toBe(false);
    }
  });

  it('adds a branch site’s services to its main site’s file', async () => {
    const { file, services, approve } = setup();
    await services.add('branch-1', ['redis'], origin, signal);
    expect(readGenerated(readFileSync(file, 'utf8')).map((service) => service.kind)).toEqual(['redis']);
    expect(approve).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'branch-1' }),
      'provision',
      expect.stringContaining('for feature-x'),
      origin,
      signal,
    );
  });

  it('adds one call at a time, so two at once keep both', async () => {
    const { file, services } = setup();
    await Promise.all([
      services.add('site-1', ['mysql'], origin, signal),
      services.add('site-1', ['redis'], origin, signal),
    ]);
    expect(readGenerated(readFileSync(file, 'utf8')).map((service) => service.kind)).toEqual([
      'mysql',
      'redis',
    ]);
  });
});

describe('readGenerated', () => {
  it('reads only its own lines, and skips what it can’t read', () => {
    expect(
      readGenerated(
        [
          'services:',
          '  "redis": { "image": "redis:8", "ports": ["127.0.0.1:6380:6379"] }',
          '  "mysql": { not json',
          '  "web": { "image": "nginx", "ports": ["127.0.0.1:80:80"] }',
          '  "postgres": { "image": "postgres:18", "environment": { "POSTGRES_DB": "shop" }, "ports": ["0.0.0.0:5432:5432", "127.0.0.1:5433:5432"] }',
          '  "mysql": { "image": "mysql:8.4", "environment": { "MYSQL_DATABASE": "${HOME}" }, "ports": [] }',
          'volumes:',
          '  "redis": {}',
        ].join('\n'),
      ),
    ).toEqual([
      // Its database isn't a plain identifier, so it isn't kept.
      { kind: 'mysql', ports: [], database: null },
      { kind: 'postgres', ports: [{ published: 5433, target: 5432 }], database: 'shop' },
      { kind: 'redis', ports: [{ published: 6380, target: 6379 }], database: null },
    ]);
  });
});

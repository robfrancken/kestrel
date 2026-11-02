import { createPublicKey, verify } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import {
  CLICKHOUSE_SERVER,
  COCKROACH_SERVER,
  cockroachCaFile,
  COMPOSE_PROJECT,
  ENV_DIR,
  ensureLibsqlKeys,
  LIBSQL_SERVER,
  libsqlToken,
  MSSQL,
  PHP_APP,
  PRIVATE_DATABASES,
  PUBLIC_DATABASES,
  SEPARATE_PROFILES,
  testCaFile,
} from '../src/environment.js';

const compose = parse(readFileSync(new URL('../docker-compose.yml', import.meta.url), 'utf8'), {
  merge: true,
});

describe('docker-compose.yml matches environment.js (spec 04 §2.2)', () => {
  it('uses the fixed project name', () => {
    expect(compose.name).toBe(COMPOSE_PROJECT);
  });

  it.each(PUBLIC_DATABASES)('publishes $service on 127.0.0.1:$port only', ({ service, engine, port }) => {
    const internalPort = { postgres: 5432, mysql: 3306, mariadb: 3306, sqlserver: 1433 }[engine];
    expect(compose.services[service].ports).toEqual([`127.0.0.1:${port}:${internalPort}`]);
  });

  it('enables TLS exactly where environment.js says', () => {
    for (const { service, tls } of PUBLIC_DATABASES) {
      const definition = JSON.stringify(compose.services[service]);
      expect(definition.includes('server.crt')).toBe(tls);
    }
  });

  it('only runs the key generator on demand', () => {
    expect(compose.services.init.profiles).toEqual(['setup']);
  });

  it('puts in profiles of their own exactly the services up starts apart', () => {
    const profiles = Object.entries(compose.services)
      .filter(([name, service]) => name !== 'init' && service.profiles !== undefined)
      .flatMap(([, service]) => service.profiles);
    expect(profiles.sort()).toEqual([...SEPARATE_PROFILES].sort());
  });

  it('publishes no service beyond 127.0.0.1', () => {
    for (const [service, definition] of Object.entries(compose.services))
      for (const port of definition.ports ?? []) expect(port, service).toMatch(/^127\.0\.0\.1:/);
  });
});

describe('SSH topology (spec 04 §2.2)', () => {
  it.each(PRIVATE_DATABASES)(
    'keeps $service off the host and reachable only from bastion-b',
    ({ service }) => {
      expect(compose.services[service].ports).toBeUndefined();
      expect(compose.services[service].networks).toEqual(['private']);
    },
  );

  it('publishes bastion-a on 127.0.0.1:22022 and joins it to the dmz', () => {
    expect(compose.services['bastion-a'].ports).toEqual(['127.0.0.1:22022:22']);
    expect(compose.services['bastion-a'].networks).toEqual(['public', 'dmz']);
  });

  it('keeps bastion-b between the dmz and the private network', () => {
    expect(compose.services['bastion-b'].ports).toBeUndefined();
    expect(compose.services['bastion-b'].networks).toEqual(['dmz', 'private']);
  });

  it('publishes php-app on 127.0.0.1:22023 and joins it to the dmz', () => {
    expect(compose.services[PHP_APP.service].ports).toEqual([`${PHP_APP.host}:${PHP_APP.port}:22`]);
    expect(compose.services[PHP_APP.service].networks).toEqual(['public', 'dmz']);
  });

  it('builds php-app with the fixture Laravel app', () => {
    const { build, volumes } = compose.services[PHP_APP.service];
    const fixture = path.resolve(ENV_DIR, build.context);
    expect(path.relative(ENV_DIR, fixture)).toBe(
      path.join('..', '..', 'packages', 'core', 'test', 'code', 'fixtures', 'laravel'),
    );
    expect(path.resolve(fixture, build.dockerfile)).toBe(path.join(ENV_DIR, 'php-app', 'Dockerfile'));
    expect(volumes).toContain('./php-app:/run/php-app-src:ro');
  });

  it('tags the php-app image that has pdo_mysql, pdo_pgsql, the /var/www/current symlink and the deploy fixture', () => {
    expect(compose.services[PHP_APP.service].image).toBe('suite-test-php-app:3');
  });

  it('makes the dmz and private networks internal', () => {
    expect(compose.networks.dmz.internal).toBe(true);
    expect(compose.networks.private.internal).toBe(true);
  });
});

describe('the libSQL server (WP 5.7)', () => {
  const libsql = compose.services[LIBSQL_SERVER.service];

  it('runs libsql-server v0.24.32, publishing Hrana and the admin API on 127.0.0.1 only', () => {
    expect(libsql.image).toBe('ghcr.io/tursodatabase/libsql-server:v0.24.32');
    expect(libsql.ports).toEqual([
      `${LIBSQL_SERVER.host}:${LIBSQL_SERVER.port}:8080`,
      `${LIBSQL_SERVER.host}:${LIBSQL_SERVER.adminPort}:9090`,
    ]);
    expect(libsql.networks).toEqual(['public']);
  });

  it('turns on namespaces and JWT auth, with only the public key mounted, read-only', () => {
    expect(libsql.command).toEqual(['/bin/sqld', '--enable-namespaces']);
    expect(libsql.environment).toMatchObject({
      SQLD_ADMIN_LISTEN_ADDR: '0.0.0.0:9090',
      SQLD_AUTH_JWT_KEY_FILE: '/run/libsql/jwt-public.pem',
    });
    expect(libsql.volumes).toEqual([
      expect.stringMatching(/\/libsql\/jwt-public\.pem:\/run\/libsql\/jwt-public\.pem:ro$/),
    ]);
    expect(JSON.stringify(libsql)).not.toContain('private');
  });

  it('checks its health on /health', () => {
    expect(libsql.healthcheck.test.join(' ')).toContain('GET /health');
  });

  it('makes the key pair once, and signs tokens the public key verifies', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'suite-libsql-keys-'));
    try {
      const files = ensureLibsqlKeys(dir);
      const first = readFileSync(files.publicKey, 'utf8');
      expect(first).toMatch(/^-----BEGIN PUBLIC KEY-----/);
      expect(statSync(files.privateKey).mode & 0o077).toBe(0);
      expect(readFileSync(ensureLibsqlKeys(dir).publicKey, 'utf8')).toBe(first);

      for (const { readOnly, a } of [
        { readOnly: false, a: 'rw' },
        { readOnly: true, a: 'ro' },
      ]) {
        const [header = '', claims = '', signature = ''] = libsqlToken({ readOnly }, dir).split('.');
        const decode = (/** @type {string} */ part) => JSON.parse(Buffer.from(part, 'base64url').toString());
        expect(decode(header)).toEqual({ alg: 'EdDSA', typ: 'JWT' });
        expect(decode(claims)).toEqual({ a });
        const signed = Buffer.from(`${header}.${claims}`);
        expect(verify(null, signed, createPublicKey(first), Buffer.from(signature, 'base64url'))).toBe(true);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the CockroachDB node (WP 5.6)', () => {
  const cockroach = compose.services[COCKROACH_SERVER.service];

  it('runs cockroach v25.4.18 as a secure single node, on 127.0.0.1:36257 only, in a profile of its own', () => {
    expect(cockroach.image).toBe('cockroachdb/cockroach:v25.4.18');
    expect(cockroach.profiles).toEqual([COCKROACH_SERVER.profile]);
    expect(cockroach.ports).toEqual([`${COCKROACH_SERVER.host}:${COCKROACH_SERVER.port}:26257`]);
    expect(cockroach.networks).toEqual(['public']);
    expect(JSON.stringify(cockroach.command)).toContain('start-single-node');
    expect(JSON.stringify(cockroach.command)).not.toContain('--insecure');
  });

  it('makes a password user with the Postgres test password', () => {
    expect(cockroach.environment).toMatchObject({
      COCKROACH_USER: COCKROACH_SERVER.user,
      COCKROACH_PASSWORD: '${SUITE_PG_PASSWORD}',
    });
  });

  it('keeps its generated certificates in the generated folder, so the host can verify the node with its CA', () => {
    expect(cockroach.volumes).toEqual([expect.stringMatching(/\/cockroach\/certs:\/cockroach\/certs$/)]);
    expect(cockroachCaFile('/x')).toBe(path.join('/x', 'cockroach', 'certs', 'ca.crt'));
  });

  it('checks its health only once the image has made the user, over TLS at 127.0.0.1', () => {
    const test = cockroach.healthcheck.test.join(' ');
    expect(test).toContain('init_success');
    expect(test).toContain('/cockroach/cockroach sql --certs-dir=/cockroach/certs --host=127.0.0.1');
    expect(cockroach.healthcheck).toMatchObject({ interval: '2s', retries: 90 });
  });
});

describe('SQL Server (WP 5.3)', () => {
  const mssql = compose.services[MSSQL.service];
  const init = readFileSync(new URL('../init/init.sh', import.meta.url), 'utf8');

  it('runs SQL Server 2022 CU27 GDR1, amd64 (under Rosetta on Apple Silicon), in a profile of its own', () => {
    expect(mssql.image).toBe('mcr.microsoft.com/mssql/server:2022-CU27-GDR1-ubuntu-22.04');
    expect(mssql.platform).toBe('linux/amd64');
    expect(mssql.profiles).toEqual([MSSQL.profile]);
    expect(PUBLIC_DATABASES.find((db) => db.service === MSSQL.service)).toMatchObject({
      engine: 'sqlserver',
      port: 31433,
      tls: true,
    });
    expect(mssql.networks).toEqual(['public']);
  });

  it('takes the Developer edition, 2 GB and the sa password from SUITE_MSSQL_PASSWORD', () => {
    expect(mssql.environment).toEqual({
      ACCEPT_EULA: 'Y',
      MSSQL_PID: 'Developer',
      MSSQL_SA_PASSWORD: '${SUITE_MSSQL_PASSWORD}',
      MSSQL_MEMORY_LIMIT_MB: 2048,
    });
  });

  it("mounts the generated mssql.conf, the test CA's certificate and its key, read-only", () => {
    expect(mssql.volumes).toEqual([
      expect.stringMatching(/\/mssql\/mssql\.conf:\/var\/opt\/mssql\/mssql\.conf:ro$/),
      expect.stringMatching(/\/tls\/server\.crt:\/var\/opt\/mssql\/tls\/server\.crt:ro$/),
      expect.stringMatching(/\/tls\/server\.key:\/var\/opt\/mssql\/tls\/server\.key:ro$/),
    ]);
  });

  it('writes an mssql.conf that names the mounted certificate and key, with TLS 1.2 and encryption optional', () => {
    const targets = mssql.volumes.map((/** @type {string} */ volume) => volume.split(':').at(-2));
    expect(init).toContain(`tlscert = ${targets[1]}`);
    expect(init).toContain(`tlskey = ${targets[2]}`);
    expect(init).toContain('tlsprotocols = 1.2');
    expect(init).toContain('forceencryption = 0');
  });

  it("checks its health with sqlcmd, reading the container's own password, never one compose interpolates", () => {
    const check = mssql.healthcheck.test.join(' ');
    expect(check).toContain('/opt/mssql-tools18/bin/sqlcmd -C');
    expect(check).toContain('$$MSSQL_SA_PASSWORD');
    expect(check).not.toContain('SUITE_MSSQL_PASSWORD');
    // SQLCMDPASSWORD keeps it off sqlcmd's command line inside the container too.
    expect(check).not.toMatch(/ -P\b/);
  });

  it('is a dependency of no other service', () => {
    for (const [name, service] of Object.entries(compose.services)) {
      if (name === MSSQL.service) continue;
      expect(JSON.stringify(service.depends_on ?? {})).not.toContain(MSSQL.service);
    }
  });
});

describe('the ClickHouse server (WP 5.5)', () => {
  const clickhouse = compose.services[CLICKHOUSE_SERVER.service];
  const usersScript = readFileSync(new URL('../config/clickhouse/users.sh', import.meta.url), 'utf8');
  const httpsConfig = readFileSync(new URL('../config/clickhouse/https.xml', import.meta.url), 'utf8');

  it('runs clickhouse-server 26.8.36.3 (Alpine), with the default services, publishing HTTP and HTTPS on 127.0.0.1 only', () => {
    expect(clickhouse.image).toBe('clickhouse/clickhouse-server:26.8.36.3-alpine');
    expect(clickhouse.profiles).toBeUndefined();
    expect(clickhouse.ports).toEqual([
      `${CLICKHOUSE_SERVER.host}:${CLICKHOUSE_SERVER.port}:8123`,
      `${CLICKHOUSE_SERVER.host}:${CLICKHOUSE_SERVER.httpsPort}:8443`,
    ]);
    expect(clickhouse.networks).toEqual(['public']);
    expect(PUBLIC_DATABASES.map((db) => db.service)).not.toContain(CLICKHOUSE_SERVER.service);
  });

  it('makes the user suite, with the Postgres test password and access management', () => {
    expect(clickhouse.environment).toEqual({
      CLICKHOUSE_USER: CLICKHOUSE_SERVER.user,
      CLICKHOUSE_PASSWORD: '${SUITE_PG_PASSWORD}',
      CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT: '1',
    });
  });

  it("mounts https.xml, the test CA's server certificate and its key, and users.sh, read-only", () => {
    expect(clickhouse.volumes).toEqual([
      './config/clickhouse/https.xml:/etc/clickhouse-server/config.d/https.xml:ro',
      expect.stringMatching(/\/tls\/server\.crt:\/etc\/clickhouse-server\/tls\/server\.crt:ro$/),
      expect.stringMatching(/\/tls\/server\.key:\/etc\/clickhouse-server\/tls\/server\.key:ro$/),
      './config/clickhouse/users.sh:/docker-entrypoint-initdb.d/users.sh:ro',
    ]);
    expect(testCaFile('/x')).toBe(path.join('/x', 'tls', 'ca.crt'));
  });

  it('serves HTTPS on 8443 with the mounted certificate and key', () => {
    const targets = clickhouse.volumes.map((/** @type {string} */ volume) => volume.split(':').at(-2));
    expect(httpsConfig).toContain('<https_port>8443</https_port>');
    expect(httpsConfig).toContain(`<certificateFile>${targets[1]}</certificateFile>`);
    expect(httpsConfig).toContain(`<privateKeyFile>${targets[2]}</privateKeyFile>`);
  });

  it("makes the read-only user with the container's own password, never one written into a file", () => {
    expect(usersScript).toContain(`CREATE USER IF NOT EXISTS ${CLICKHOUSE_SERVER.readOnlyUser}`);
    expect(usersScript).toContain('IDENTIFIED WITH sha256_password BY');
    expect(usersScript).toContain('SETTINGS readonly = 1');
    expect(usersScript).toContain('"$CLICKHOUSE_PASSWORD"');
    expect(usersScript).toMatch(/^set -eu$/m);
    expect(usersScript).not.toMatch(/^set -[a-z]*x/m);
    expect(usersScript).not.toContain('no_password');
    expect(usersScript).not.toContain('SUITE_PG_PASSWORD');
  });

  it('is limited to 512 MB', () => {
    expect(clickhouse.mem_limit).toBe('512m');
  });

  it('checks its health on /ping, which needs no password', () => {
    expect(clickhouse.healthcheck.test).toEqual(['CMD', 'wget', '-qO-', 'http://127.0.0.1:8123/ping']);
    expect(JSON.stringify(clickhouse.healthcheck)).not.toMatch(/PASSWORD/i);
  });

  it('is a dependency of no other service', () => {
    for (const [name, service] of Object.entries(compose.services)) {
      if (name === CLICKHOUSE_SERVER.service) continue;
      expect(JSON.stringify(service.depends_on ?? {})).not.toContain(CLICKHOUSE_SERVER.service);
    }
  });
});

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import {
  COMPOSE_PROJECT,
  ENV_DIR,
  PHP_APP,
  PRIVATE_DATABASES,
  PUBLIC_DATABASES,
} from '../src/environment.js';

const compose = parse(readFileSync(new URL('../docker-compose.yml', import.meta.url), 'utf8'), {
  merge: true,
});

describe('docker-compose.yml matches environment.js (spec 04 §2.2)', () => {
  it('uses the fixed project name', () => {
    expect(compose.name).toBe(COMPOSE_PROJECT);
  });

  it.each(PUBLIC_DATABASES)('publishes $service on 127.0.0.1:$port only', ({ service, engine, port }) => {
    const internalPort = engine === 'postgres' ? 5432 : 3306;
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

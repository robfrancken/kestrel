import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import { COMPOSE_PROJECT, PUBLIC_DATABASES } from '../src/environment.js';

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

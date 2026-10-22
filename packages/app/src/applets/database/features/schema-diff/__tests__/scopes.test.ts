import type { ConnectionConfig } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { dialectOf } from '#app/shared/dialect';
import { sameFamily, sourceCandidates } from '../composables/scopes';

// Which connections a side may compare with (WP 5.12 §2.7, Q3): one engine family, MySQL and MariaDB together.

const config = (id: string, engine: string) => ({ id, name: id, engine }) as unknown as ConnectionConfig;

describe('engine families', () => {
  it('compares MySQL with MariaDB, and never across families', () => {
    expect(sameFamily('mysql', 'mariadb')).toBe(true);
    expect(sameFamily('postgres', 'postgres')).toBe(true);
    expect(sameFamily('postgres', 'mysql')).toBe(false);
    expect(sameFamily('redis', 'redis')).toBe(true);
    expect(sameFamily('redis', 'mongodb')).toBe(false);
  });

  it('offers a target’s source only the connections of its family, in their order', () => {
    const all = [
      config('a', 'postgres'),
      config('b', 'mysql'),
      config('c', 'mariadb'),
      config('d', 'sqlite'),
    ];
    expect(sourceCandidates(all, 'mariadb').map((c) => c.id)).toEqual(['b', 'c']);
    expect(sourceCandidates(all, 'sqlite').map((c) => c.id)).toEqual(['d']);
  });
});

describe('dialectOf', () => {
  it('names the sql-tools dialect of an engine, generic for any other', () => {
    expect(dialectOf('postgres')).toBe('postgres');
    expect(dialectOf('mariadb')).toBe('mariadb');
    expect(dialectOf('redis')).toBe('generic');
    expect(dialectOf(null)).toBe('generic');
  });
});

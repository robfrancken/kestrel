import { describe, expect, it } from 'vitest';

import { mariadbDescriptor, mysqlDescriptor } from '../src';
import { mysqlCapabilitiesFor } from '../src/capabilities';

const mysql = (versionNumber: number) => ({ version: '', versionNumber, flavor: 'mysql' });
const mariadb = (versionNumber: number) => ({ version: '', versionNumber, flavor: 'mariadb' });

describe('mysqlCapabilitiesFor', () => {
  it('gives MySQL no RETURNING', () => {
    expect(mysqlCapabilitiesFor(mysql(80043)).returning).toBe('none');
    expect(mysqlCapabilitiesFor(mysql(90400)).returning).toBe('none');
  });

  it('gives MariaDB 10.5 and later INSERT/DELETE … RETURNING', () => {
    expect(mysqlCapabilitiesFor(mariadb(100500)).returning).toBe('insertDelete');
    expect(mysqlCapabilitiesFor(mariadb(110803)).returning).toBe('insertDelete');
    expect(mysqlCapabilitiesFor(mariadb(100411)).returning).toBe('none');
  });

  it.each([mysql(80043), mariadb(101114)])('shares the engine-wide flags (%o)', (server) => {
    expect(mysqlCapabilitiesFor(server)).toMatchObject({
      schemas: false,
      multipleDatabases: true,
      databaseSwitchInSession: true,
      transactionalDdl: false,
      columnReorder: true,
      cancel: true,
      explain: true,
      identifierMaxLength: 64,
    });
  });

  it('lists sequences only for MariaDB', () => {
    expect(mysqlCapabilitiesFor(mariadb(101114)).objectKinds).toContain('sequence');
    expect(mysqlCapabilitiesFor(mysql(80043)).objectKinds).not.toContain('sequence');
  });
});

describe('descriptor.capabilitiesFor', () => {
  it('follows the server flavour, whichever descriptor connected', () => {
    expect(mysqlDescriptor.capabilitiesFor(mariadb(110803)).returning).toBe('insertDelete');
    expect(mariadbDescriptor.capabilitiesFor(mysql(80406)).returning).toBe('none');
  });

  it("falls back to the descriptor's flavour when the server's is unknown", () => {
    const unknown = { version: '', versionNumber: null, flavor: null };
    expect(mariadbDescriptor.capabilitiesFor(unknown).objectKinds).toContain('sequence');
    expect(mysqlDescriptor.capabilitiesFor(unknown).returning).toBe('none');
  });
});

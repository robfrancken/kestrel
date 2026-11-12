import { describe, expect, it } from 'vitest';

import { detectFlavor, parseVersionNumber, serverInfoFor } from '../src/flavor';

// `@@version` and `@@version_comment` as the five test servers report them (test/env).
describe('detectFlavor', () => {
  it.each([
    ['8.0.43', 'MySQL Community Server - GPL', 'mysql', 80043],
    ['8.4.6', 'MySQL Community Server - GPL', 'mysql', 80406],
    ['9.4.0', 'MySQL Community Server - GPL', 'mysql', 90400],
    ['10.11.14-MariaDB-ubu2204', 'mariadb.org binary distribution', 'mariadb', 101114],
    ['11.8.3-MariaDB-ubu2404', 'mariadb.org binary distribution', 'mariadb', 110803],
    ['5.5.5-10.11.14-MariaDB', 'mariadb.org binary distribution', 'mariadb', 101114],
  ])('reads %s', (version, comment, flavor, number) => {
    expect(detectFlavor(version, comment)).toEqual({ flavor, versionNumber: number });
  });

  it('recognizes MariaDB from the comment alone', () => {
    expect(detectFlavor('10.6.1', 'MariaDB Server').flavor).toBe('mariadb');
  });

  it('gives a null version number for an unreadable version', () => {
    expect(parseVersionNumber('unknown')).toBeNull();
  });

  it('builds ServerInfo', () => {
    expect(serverInfoFor('11.8.3-MariaDB-ubu2404', 'mariadb.org binary distribution')).toEqual({
      version: '11.8.3-MariaDB-ubu2404',
      versionNumber: 110803,
      flavor: 'mariadb',
      managed: null,
    });
  });

  it('tells RDS and Aurora from their base directory (WP 5.10, K2)', () => {
    expect(serverInfoFor('8.0.43', 'Source distribution', '/rdsdbbin/mysql-8.0.43.R1/').managed).toBe('rds');
    expect(
      serverInfoFor('8.0.39', 'Source distribution', '/rdsdbbin/oscar-8.0.mysql_aurora.3.08.0/').managed,
    ).toBe('rds');
    expect(serverInfoFor('8.0.43', 'MySQL Community Server - GPL', '/usr/').managed).toBeNull();
    expect(serverInfoFor('8.0.43', 'MySQL Community Server - GPL').managed).toBeNull();
  });
});

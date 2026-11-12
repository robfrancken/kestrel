import type { Connection } from 'mysql2';
import { describe, expect, it, vi } from 'vitest';

import { detectFlavor, parseVersionNumber, serverInfoFor } from '../src/flavor';
import { MysqlSession } from '../src/session';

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

// WP 5.11 (plan §2.2): MySQL 8.0.16 and later can read `%` and `_` in a grant's database name literally
// (partial_revokes), so the security DDL needs to know. Read once, at connect.
describe('MysqlSession.readServer: partial_revokes', () => {
  const sessionAnswering = (version: string, comment: string, partialRevokes: string | Error) => {
    const connection = { on: () => undefined, handlePacket: () => undefined };
    const session = new MysqlSession(connection as unknown as Connection, 'mysql');
    const sent: string[] = [];
    vi.spyOn(session, 'query').mockImplementation((sql: string) => {
      sent.push(sql);
      if (sql.includes('partial_revokes'))
        return partialRevokes instanceof Error
          ? Promise.reject(partialRevokes)
          : Promise.resolve([[partialRevokes]]);
      return Promise.resolve([[version, comment, 'STRICT_TRANS_TABLES', '7']]);
    });
    return { session, sent };
  };

  it.each([
    ['1', true],
    ['0', false],
  ])('reads it on MySQL 8.0.16 and later (%s)', async (value, expected) => {
    const { session, sent } = sessionAnswering('8.4.6', 'MySQL Community Server - GPL', value);
    await session.readServer();
    expect(session.server.partialRevokes).toBe(expected);
    await session.readServer();
    expect(sent.filter((sql) => sql.includes('partial_revokes'))).toHaveLength(1);
    expect(session.server.partialRevokes).toBe(expected);
  });

  it('has none before 8.0.16, on MariaDB, or when the server won’t say', async () => {
    for (const [version, comment] of [
      ['8.0.15', 'MySQL Community Server - GPL'],
      ['11.8.3-MariaDB-ubu2404', 'mariadb.org binary distribution'],
    ]) {
      const { session, sent } = sessionAnswering(version ?? '', comment ?? '', '1');
      await session.readServer();
      expect(session.server.partialRevokes).toBe(false);
      expect(sent.some((sql) => sql.includes('partial_revokes'))).toBe(false);
    }
    const { session } = sessionAnswering('8.4.6', '', new Error('no'));
    await session.readServer();
    expect(session.server.partialRevokes).toBeNull();
  });
});

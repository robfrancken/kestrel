import { describe, expect, it } from 'vitest';

import { errorPosition, mapConnectionError, mapPostgresError } from '../src/errors';

/** A server ErrorResponse as pg's DatabaseError carries it. */
const server = (code: string, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(`server says ${code}`), { code, severity: 'ERROR', ...extra });
const socket = (code: string, message = `socket ${code}`) => Object.assign(new Error(message), { code });

describe('mapConnectionError', () => {
  it.each([
    [server('28P01'), 'AUTH_FAILED'],
    [server('28000'), 'AUTH_FAILED'],
    [server('3D000'), 'DATABASE_NOT_FOUND'],
    [socket('ECONNREFUSED'), 'CONNECTION_REFUSED'],
    [socket('ENOTFOUND'), 'CONNECTION_REFUSED'],
    [new Error('timeout expired'), 'CONNECTION_TIMEOUT'],
    [socket('ETIMEDOUT'), 'CONNECTION_TIMEOUT'],
    [new Error('Connection terminated unexpectedly'), 'CONNECTION_LOST'],
    [socket('ECONNRESET'), 'CONNECTION_LOST'],
    [new Error('The server does not support SSL connections'), 'TLS_ERROR'],
    [socket('SELF_SIGNED_CERT_IN_CHAIN', 'self-signed certificate in certificate chain'), 'TLS_ERROR'],
    [
      socket('ERR_TLS_CERT_ALTNAME_INVALID', "Hostname/IP does not match certificate's altnames"),
      'TLS_ERROR',
    ],
    [socket('UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'unable to verify the first certificate'), 'TLS_ERROR'],
    [new Error('something odd'), 'INTERNAL'],
  ])('%s → %s', (error, code) => {
    expect(mapConnectionError(error)).toMatchObject({ code, message: error.message });
  });

  it('marks network failures retryable and authentication failures not', () => {
    expect(mapConnectionError(socket('ECONNREFUSED')).retryable).toBe(true);
    expect(mapConnectionError(server('28P01')).retryable).toBe(false);
  });
});

describe('mapPostgresError', () => {
  it('maps 57014 to CANCELLED after a cancel request and to TIMEOUT otherwise', () => {
    const error = server('57014', { message: 'canceling statement due to statement timeout' });
    expect(mapPostgresError(error, 'SELECT 1', true)).toMatchObject({
      code: 'CANCELLED',
      engineCode: '57014',
    });
    expect(mapPostgresError(error, 'SELECT 1', false)).toMatchObject({
      code: 'TIMEOUT',
      engineCode: '57014',
    });
  });

  it("maps another session's cancel (pg_cancel_backend) to CANCELLED (WP 5.10)", () => {
    const error = server('57014', { message: 'canceling statement due to user request' });
    expect(mapPostgresError(error, 'SELECT 1', false)).toMatchObject({
      code: 'CANCELLED',
      engineCode: '57014',
    });
  });

  it('maps 25006 to READ_ONLY_VIOLATION', () => {
    expect(mapPostgresError(server('25006'), 'INSERT …')).toMatchObject({ code: 'READ_ONLY_VIOLATION' });
  });

  it('maps connection-class and socket errors like connect does', () => {
    expect(mapPostgresError(server('08006'), 'SELECT 1')).toMatchObject({ code: 'CONNECTION_LOST' });
    expect(mapPostgresError(new Error('Connection terminated unexpectedly'), 'SELECT 1')).toMatchObject({
      code: 'CONNECTION_LOST',
    });
    expect(mapPostgresError(server('57P01'), 'SELECT 1')).toMatchObject({ code: 'CONNECTION_LOST' });
  });

  it('keeps everything else as QUERY_ERROR with engine code, detail, hint and position', () => {
    const error = server('23505', {
      message: 'duplicate key value violates unique constraint "u"',
      detail: 'Key (email)=(a) already exists.',
      hint: 'Pick another email.',
      position: '8',
    });
    expect(mapPostgresError(error, 'SELECT  bad')).toMatchObject({
      code: 'QUERY_ERROR',
      message: 'duplicate key value violates unique constraint "u"',
      engineCode: '23505',
      detail: 'Key (email)=(a) already exists.',
      hint: 'Pick another email.',
      position: { offset: 7, line: 1, column: 8 },
      retryable: false,
    });
  });

  it('leaves position out when the server gives none', () => {
    expect(mapPostgresError(server('42P01'), 'SELECT 1').position).toBeUndefined();
  });
});

describe('errorPosition', () => {
  it('converts a 1-based character position to offset, line and column', () => {
    expect(errorPosition('SELEC 1', 1)).toEqual({ offset: 0, line: 1, column: 1 });
    expect(errorPosition('SELECT 1\nFROM x\nWHER y', 17)).toEqual({ offset: 16, line: 3, column: 1 });
    expect(errorPosition('a\r\nb', 4)).toEqual({ offset: 3, line: 2, column: 1 });
  });

  it('counts characters, not UTF-16 units, so emoji and multi-byte text before the error are right', () => {
    const sql = "SELECT '🦄👩‍💻'\n, 'é表' FROMM x";
    // The server counts code points: 🦄 is one character, 👩‍💻 is three (woman, ZWJ, laptop).
    const chars = [...sql];
    const at = chars.indexOf('M') + 1 + 1; // the second M of FROMM, 1-based
    const position = errorPosition(sql, at);
    expect(sql.slice(position.offset, position.offset + 1)).toBe('M');
    expect(sql.slice(position.offset - 4, position.offset + 1)).toBe('FROMM'.slice(0, 5));
    expect(position.line).toBe(2);
    expect(position.column).toBe(sql.slice(sql.indexOf('\n') + 1).indexOf('FROMM') + 5);
  });

  it('clamps a position past the end', () => {
    expect(errorPosition('SELECT', 99)).toEqual({ offset: 6, line: 1, column: 7 });
  });
});

describe('missing privileges to signal a backend (WP 5.10)', () => {
  const denied = (message: string, detail?: string) =>
    mapPostgresError(server('42501', { message, ...(detail === undefined ? {} : { detail }) }), 'SELECT 1');

  it('names pg_signal_backend, in the wording of 14 and 15 and of 16 and later', () => {
    for (const error of [
      denied('must be a member of the role whose process is being terminated or member of pg_signal_backend'),
      denied('must be a member of the role whose query is being canceled or member of pg_signal_backend'),
      denied(
        'permission denied to terminate process',
        'Only roles with privileges of the role whose process is being terminated or with privileges of the "pg_signal_backend" role may terminate this process.',
      ),
      denied(
        'permission denied to cancel query',
        'Only roles with privileges of the role whose query is being canceled or with privileges of the "pg_signal_backend" role may cancel this query.',
      ),
    ])
      expect(error).toMatchObject({
        code: 'QUERY_ERROR',
        engineCode: '42501',
        data: { reason: 'missingPrivilege', privilege: 'pg_signal_backend' },
      });
  });

  it("names superuser for a superuser's session", () => {
    for (const error of [
      denied('must be a superuser to terminate superuser process'),
      denied('must be a superuser to cancel superuser query'),
      denied(
        'permission denied to terminate process',
        'Only roles with the SUPERUSER attribute may terminate processes of roles with the SUPERUSER attribute.',
      ),
    ])
      expect(error.data).toEqual({ reason: 'missingPrivilege', privilege: 'superuser' });
  });

  it('leaves other permission errors as they are', () => {
    expect(denied('permission denied for table orders').data).toBeUndefined();
  });
});

describe('missing privileges to manage roles, and roles still in use (WP 5.11)', () => {
  const denied = (message: string, detail?: string) =>
    mapPostgresError(
      server('42501', { message, ...(detail === undefined ? {} : { detail }) }),
      'DROP ROLE "x"',
    ).data;
  const privilege = (name: string) => ({ reason: 'missingPrivilege', privilege: name });

  it('names CREATEROLE, in the wording of 14 and 15 and of 16 and later', () => {
    expect(denied('permission denied to create role')).toEqual(privilege('CREATEROLE'));
    expect(denied('permission denied to drop role')).toEqual(privilege('CREATEROLE'));
    expect(
      denied(
        'permission denied to create role',
        'Only roles with the CREATEROLE attribute may create roles.',
      ),
    ).toEqual(privilege('CREATEROLE'));
    expect(
      denied(
        'permission denied to alter role',
        'Only roles with the CREATEROLE attribute and the ADMIN option on role "app" may alter this role.',
      ),
    ).toEqual(privilege('CREATEROLE'));
  });

  it('names superuser, or the attribute 16 and later ask for', () => {
    expect(denied('must be superuser to alter superuser roles or change superuser attribute')).toEqual(
      privilege('superuser'),
    );
    expect(denied('must be superuser to alter replication roles or change replication attribute')).toEqual(
      privilege('superuser'),
    );
    expect(
      denied(
        'permission denied to create role',
        'Only roles with the SUPERUSER attribute may create roles with the SUPERUSER attribute.',
      ),
    ).toEqual(privilege('superuser'));
    expect(
      denied(
        'permission denied to create role',
        'Only roles with the REPLICATION attribute may create roles with the REPLICATION attribute.',
      ),
    ).toEqual(privilege('REPLICATION'));
  });

  it('names the ADMIN option a role grant needs', () => {
    expect(denied('must have admin option on role "readers"')).toEqual(privilege('ADMIN OPTION'));
    expect(
      denied(
        'permission denied to grant role "readers"',
        'Only roles with the ADMIN option on role "readers" may grant this role.',
      ),
    ).toEqual(privilege('ADMIN OPTION'));
  });

  it('says credcheck refuses a hashed password, never that signing in failed (review of #227)', () => {
    const error = mapPostgresError(
      server('28000', { message: 'password type is not a plain text' }),
      'ALTER ROLE "app" WITH PASSWORD \'SCRAM-SHA-256$4096:…\'',
    );
    expect(error).toMatchObject({ code: 'QUERY_ERROR', engineCode: '28000' });
    expect(error.message).toMatch(/credcheck/);
    expect(error.hint).toMatch(/credcheck\.encrypted_password_allowed/);
    // Any other 28000 keeps its meaning.
    expect(mapPostgresError(server('28000'), 'SELECT 1').code).toBe('AUTH_FAILED');
  });

  it('says a role still owns or holds something (2BP01)', () => {
    const error = mapPostgresError(
      server('2BP01', {
        message: 'role "app" cannot be dropped because some objects depend on it',
        detail: 'owner of table orders',
      }),
      'DROP ROLE "app"',
    );
    expect(error).toMatchObject({
      code: 'QUERY_ERROR',
      engineCode: '2BP01',
      data: { reason: 'hasDependents' },
    });
  });
});

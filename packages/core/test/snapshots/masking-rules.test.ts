import { describe, expect, it } from 'vitest';

import { maskingOf, sessionTables, type SourceTable } from '#core/snapshots/masking/rules';

// Capture and snapshot design §13.1 and the #352 notes (WP 13.19c): which columns a clone masks, and why. The team's
// rules first (a table's column, then a column of that name anywhere, `keep` turning a detected column off), then
// names as whole words (username, user_name and login too), then Postgres's network types; secret columns always,
// whatever the rules say. A function the column's type can't take becomes NULL when the column allows it, else the
// plan is refused. Text and JSON columns of a masked table that nothing masks are listed to check by hand.

const col = (name: string, type = 'character varying', nullable = true) => ({ name, type, nullable });

const users: SourceTable = {
  schema: 'public',
  name: 'users',
  columns: [
    col('id', 'integer', false),
    col('name'),
    col('email', 'character varying', false),
    col('username'),
    col('password', 'character varying', false),
    col('remember_token'),
    col('two_factor_recovery_codes', 'text'),
    col('notes', 'text'),
    col('settings', 'jsonb'),
    col('locale'),
    col('signed_in_from', 'inet'),
    col('date_of_birth', 'date'),
  ],
};
const orders: SourceTable = {
  schema: 'public',
  name: 'orders',
  columns: [col('id', 'integer', false), col('name'), col('status'), col('payload', 'jsonb')],
};

describe('a clone’s masked columns', () => {
  it('finds names, secrets and network types, and lists free text to check by hand', () => {
    const { masking, checkByHand } = maskingOf([users, orders], []);
    expect(masking).toEqual([
      { table: 'users', column: 'name', fn: 'name', reason: 'name' },
      { table: 'users', column: 'email', fn: 'email', reason: 'name' },
      { table: 'users', column: 'username', fn: 'name', reason: 'name' },
      { table: 'users', column: 'password', fn: 'text', reason: 'secret' },
      { table: 'users', column: 'remember_token', fn: 'null', reason: 'secret' },
      { table: 'users', column: 'two_factor_recovery_codes', fn: 'null', reason: 'secret' },
      { table: 'users', column: 'signed_in_from', fn: 'ip', reason: 'type' },
      { table: 'users', column: 'date_of_birth', fn: 'date', reason: 'name' },
    ]);
    // `name` is a person's only on tables like users; orders has nothing masked, so nothing to check by hand there.
    expect(checkByHand).toEqual([
      { table: 'users', column: 'notes' },
      { table: 'users', column: 'settings' },
      { table: 'users', column: 'locale' },
    ]);
  });

  it('masks the #374 review’s secret names as secrets, and leaves a session table to be emptied', () => {
    const accounts: SourceTable = {
      schema: 'public',
      name: 'accounts',
      columns: [
        col('pwd'),
        col('otp_code'),
        col('stripe_key'),
        col('salt'),
        col('pin', 'character varying', false),
      ],
    };
    const sessions: SourceTable = {
      schema: 'public',
      name: 'sessions',
      columns: [col('id', 'character varying', false), col('payload', 'text', false), col('ip_address')],
    };
    const { masking, checkByHand } = maskingOf([accounts, sessions], []);
    expect(masking.map((m) => [m.table, m.column, m.fn, m.reason])).toEqual([
      ['accounts', 'pwd', 'null', 'secret'],
      ['accounts', 'otp_code', 'null', 'secret'],
      ['accounts', 'stripe_key', 'null', 'secret'],
      ['accounts', 'salt', 'null', 'secret'],
      ['accounts', 'pin', 'text', 'secret'],
    ]);
    expect(checkByHand).toEqual([]);
    expect(sessionTables([accounts, sessions])).toEqual(['sessions']);
  });

  it('detects user_name and login as names too', () => {
    const accounts: SourceTable = {
      schema: 'public',
      name: 'accounts',
      columns: [col('user_name'), col('login')],
    };
    expect(maskingOf([accounts], []).masking.map((m) => [m.column, m.fn])).toEqual([
      ['user_name', 'name'],
      ['login', 'name'],
    ]);
  });

  it('follows the team’s rules, a table’s column before a column anywhere, and keep, but never for a secret', () => {
    const { masking } = maskingOf(
      [users, orders],
      [
        {
          tables: { users: { email: 'hash', notes: 'text', password: 'keep' }, orders: { status: 'keep' } },
          columns: { email: 'null', locale: 'text' },
          keep: ['users.username'],
        },
      ],
    );
    const fnOf = (table: string, column: string) =>
      masking.find((m) => m.table === table && m.column === column) ?? null;
    expect(fnOf('users', 'email')).toEqual({ table: 'users', column: 'email', fn: 'hash', reason: 'rule' });
    expect(fnOf('users', 'notes')).toMatchObject({ fn: 'text', reason: 'rule' });
    expect(fnOf('users', 'locale')).toMatchObject({ fn: 'text', reason: 'rule' });
    expect(fnOf('users', 'username')).toBeNull();
    expect(fnOf('users', 'password')).toMatchObject({ fn: 'text', reason: 'secret' });
    expect(fnOf('orders', 'status')).toBeNull();
  });

  it('looks rules up as own properties only', () => {
    const odd: SourceTable = {
      schema: 'public',
      name: 'odd',
      columns: [col('constructor'), col('toString')],
    };
    expect(maskingOf([odd], [{ columns: {} }]).masking).toEqual([]);
  });

  it('finds camelCase names as words', () => {
    const people: SourceTable = {
      schema: 'public',
      name: 'contacts',
      columns: [col('emailAddress'), col('firstName'), col('phoneNumber'), col('dateOfBirth', 'date')],
    };
    expect(maskingOf([people], []).masking.map((m) => [m.column, m.fn])).toEqual([
      ['emailAddress', 'email'],
      ['firstName', 'name'],
      ['phoneNumber', 'phone'],
      ['dateOfBirth', 'date'],
    ]);
  });

  it('leaves a name match its type can’t take to check by hand, NULL or not, and never refuses for it', () => {
    const typed: SourceTable = {
      schema: 'public',
      name: 'people',
      columns: [
        col('email_verified', 'boolean', false),
        col('login_count', 'integer', false),
        col('city_id', 'bigint'),
        col('phone_kind', 'phone_kinds', false),
        col('mac', 'macaddr'),
      ],
    };
    const { masking, checkByHand } = maskingOf([typed], []);
    expect(masking).toEqual([{ table: 'people', column: 'mac', fn: 'null', reason: 'type' }]);
    expect(checkByHand).toEqual([
      { table: 'people', column: 'email_verified' },
      { table: 'people', column: 'login_count' },
      { table: 'people', column: 'city_id' },
      { table: 'people', column: 'phone_kind' },
    ]);
  });

  it('masks a NOT NULL secret of any type with a constant of its type, never refusing', () => {
    const secrets: SourceTable = {
      schema: 'public',
      name: 'devices',
      columns: [col('pin', 'integer', false), col('salt', 'bytea', false), col('api_token', 'uuid')],
    };
    expect(maskingOf([secrets], []).masking).toEqual([
      { table: 'devices', column: 'pin', fn: 'text', reason: 'secret' },
      { table: 'devices', column: 'salt', fn: 'text', reason: 'secret' },
      { table: 'devices', column: 'api_token', fn: 'null', reason: 'secret' },
    ]);
  });

  it('refuses only a rule the column’s type can’t take, which the project file can fix', () => {
    const counts: SourceTable = {
      schema: 'public',
      name: 'users',
      columns: [col('login_count', 'integer', false)],
    };
    expect(() => maskingOf([counts], [{ columns: { login_count: 'email' } }])).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'maskingIncomplete' } }),
    );
  });

  it('masks a NOT NULL column a rule sets to null with text', () => {
    const { masking } = maskingOf([users], [{ tables: { users: { locale: 'null' } } }]);
    expect(masking.find((m) => m.column === 'locale')).toMatchObject({ fn: 'null' });
    const strict: SourceTable = { schema: 'shop', name: 'users', columns: [col('locale', 'varchar', false)] };
    expect(maskingOf([strict], [{ columns: { locale: 'null' } }]).masking).toEqual([
      { table: 'users', column: 'locale', fn: 'text', reason: 'rule' },
    ]);
  });
});

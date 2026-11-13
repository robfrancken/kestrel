import type { PrivilegeGrant } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { whatItCanDo } from '../composables/format';

// UI-15 (board NebUsers): an account's privileges in words, one line per thing it holds them on.

const t = (key: string, params?: Record<string, unknown>): string =>
  params ? `${key}(${Object.values(params).join('|')})` : key;

function grant(privilege: string, object: PrivilegeGrant['object'], name = 'shop_ro'): PrivilegeGrant {
  return { principal: { name }, privilege, grantable: false, grantor: null, object };
}
const everyTable = { kind: 'schema', name: 'public', pattern: '*' } as const;
const daily = {
  kind: 'object',
  ref: { connectionId: 'c', database: 'shop', schema: 'analytics', name: 'daily_sales', kind: 'table' },
} as const;

describe('whatItCanDo', () => {
  it('says what the account may do on each thing, in words, with the privileges beside it', () => {
    const lines = whatItCanDo(
      [
        grant('SELECT', everyTable),
        grant('SELECT', daily),
        grant('INSERT', daily),
        grant('UPDATE', daily),
        grant('SELECT', everyTable, 'someone_else'),
      ],
      { name: 'shop_ro' },
      t,
    );
    expect(lines.map((line) => line.words)).toEqual([
      'users.can.read(users.can.target.schemaObjects(public))',
      'users.can.readWrite(analytics.daily_sales)',
    ]);
    expect(lines[1]?.privileges).toBe('SELECT, INSERT, UPDATE');
  });

  it('names everything, using, connecting, and anything else by its privileges', () => {
    const server = { kind: 'global', name: null, pattern: null } as const;
    const db = { kind: 'database', name: 'shop', pattern: null } as const;
    const words = (privilege: string, object: PrivilegeGrant['object']) =>
      whatItCanDo([grant(privilege, object)], { name: 'shop_ro' }, t)[0]?.words;
    expect(words('ALL PRIVILEGES', server)).toBe('users.can.all(users.can.target.server)');
    expect(words('CONNECT', db)).toBe('users.can.connect(users.can.target.database(shop))');
    expect(words('TRIGGER', daily)).toBe('users.can.other(TRIGGER|analytics.daily_sales)');
    expect(words('INSERT', daily)).toBe('users.can.insert(analytics.daily_sales)');
  });
});

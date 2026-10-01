import { describe, expect, it } from 'vitest';

import {
  CONTRACT_VERSION,
  CellValueSchema,
  ConnectionDraftSchema,
  FilterGroupSchema,
  SecretKeySchema,
  SessionKeySchema,
  contractMajor,
  type ConnectionDraft,
} from '../index';

const draft: ConnectionDraft = {
  name: 'prod-eu',
  engine: 'postgres',
  groupId: null,
  color: '#2563eb',
  environment: 'production',
  safeMode: 'default',
  host: 'db.example.com',
  port: 5432,
  socketPath: null,
  database: 'shop',
  user: 'app',
  file: null,
  ssl: { mode: 'verify-full', caFile: null, certFile: null, keyFile: null },
  ssh: { hops: [{ alias: 'bastion', host: null, port: null, user: null, auth: 'auto', keyFile: null }] },
  options: {},
  secretPolicy: { dbPassword: 'ask' },
  secrets: { dbPassword: 'hunter2', 'sshPassphrase:0': null },
};

describe('schemas parse what the spec allows and reject the rest', () => {
  it('secret keys carry a hop index', () => {
    for (const key of ['dbPassword', 'sshPassword:0', 'sshPassphrase:4']) {
      expect(SecretKeySchema.safeParse(key).success, key).toBe(true);
    }
    for (const key of ['sshPassword:', 'sshPassword:x', 'apiKey']) {
      expect(SecretKeySchema.safeParse(key).success, key).toBe(false);
    }
  });

  it('session keys are browse or tab:<id>', () => {
    expect(SessionKeySchema.safeParse('browse').success).toBe(true);
    expect(SessionKeySchema.safeParse('tab:9f2c').success).toBe(true);
    expect(SessionKeySchema.safeParse('tab:').success).toBe(false);
    expect(SessionKeySchema.safeParse('meta').success).toBe(false); // internal keys are never exposed
  });

  it('cell values nest through arrays and keep exact numbers as text', () => {
    const value = {
      $t: 'array',
      v: [1, null, { $t: 'bigint', v: '9007199254740993' }, { $t: 'array', v: ['x'] }],
    };
    expect(CellValueSchema.parse(value)).toEqual(value);
    expect(CellValueSchema.safeParse({ $t: 'bigint', v: 42 }).success).toBe(false); // bigints travel as text
    expect(CellValueSchema.safeParse(undefined).success).toBe(false);
  });

  it('filter groups nest', () => {
    const group = {
      type: 'group',
      id: 'g1',
      enabled: true,
      op: 'and',
      items: [
        {
          type: 'condition',
          id: 'c1',
          enabled: true,
          column: 'status',
          operator: 'in',
          value: ['paid', 'sent'],
        },
        { type: 'group', id: 'g2', enabled: false, op: 'or', items: [] },
      ],
    };
    expect(FilterGroupSchema.parse(group)).toEqual(group);
  });

  it('a connection draft keeps write-only secrets and allows 1 to 5 SSH hops', () => {
    expect(ConnectionDraftSchema.parse(draft)).toEqual(draft);
    expect(ConnectionDraftSchema.safeParse({ ...draft, ssh: { hops: [] } }).success).toBe(false);
    expect(ConnectionDraftSchema.safeParse({ ...draft, color: 'blue' }).success).toBe(false);
  });

  it('the contract version is 1.0.0', () => {
    expect(CONTRACT_VERSION).toBe('1.0.0');
    expect(contractMajor('2.3.4')).toBe(2);
    expect(contractMajor('banana')).toBeNull();
  });
});

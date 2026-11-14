import type { DriverInfo } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { createMockCoreClient } from '@suite/mock-core/testing';
import { blankDraft } from '../stores/draft';
import { fieldKeyOf, validateDraft } from '../composables/validation';

// WP 1.11 scope item 2 (validation): required fields and ranges, from the driver's field specs.

const drivers: DriverInfo[] = await createMockCoreClient().drivers.list();
const driver = (engine: string): DriverInfo => {
  const found = drivers.find((d) => d.engine === engine);
  if (!found) throw new Error(engine);
  return found;
};

const valid = () => ({
  ...blankDraft(driver('postgres')),
  name: 'app',
  host: 'db.example.com',
  user: 'app',
});

describe('validateDraft', () => {
  it('accepts a complete draft', () => {
    expect(validateDraft(valid(), driver('postgres'))).toEqual({});
  });

  it('needs a name', () => {
    expect(validateDraft({ ...valid(), name: '  ' }, driver('postgres'))).toEqual({
      name: 'connections.validation.required',
    });
  });

  it("needs the driver's required fields, and only those", () => {
    expect(validateDraft({ ...valid(), host: null, user: '' }, driver('postgres'))).toEqual({
      host: 'connections.validation.required',
      user: 'connections.validation.required',
    });
    expect(validateDraft({ ...valid(), database: null }, driver('postgres'))).toEqual({});
  });

  it('skips the fields a sign-in fills itself: Cloud SQL’s host and port, Redshift’s user (B10)', () => {
    const cloudSql = { kind: 'gcpCloudSqlIam', instance: 'p:europe-west4:db', ipType: 'public' } as const;
    expect(
      validateDraft({ ...valid(), host: null, port: Number.NaN, auth: cloudSql }, driver('postgres')),
    ).toEqual({});
    const redshift = {
      kind: 'awsRedshiftIam',
      target: { kind: 'cluster', clusterId: 'analytics' },
      accessKeyId: null,
      profile: null,
      region: null,
    } as const;
    expect(validateDraft({ ...valid(), user: '', auth: redshift }, driver('redshift'))).toEqual({});
    expect(validateDraft({ ...valid(), host: null, auth: redshift }, driver('redshift'))).toEqual({
      host: 'connections.validation.required',
    });
  });

  it('checks the port range', () => {
    for (const port of [0, 65536, Number.NaN, 1.5])
      expect(validateDraft({ ...valid(), port }, driver('postgres'))).toEqual({
        port: 'connections.validation.port',
      });
    expect(validateDraft({ ...valid(), port: 65535 }, driver('postgres'))).toEqual({});
  });

  it('checks number options', () => {
    const sqlite = { ...blankDraft(driver('sqlite')), name: 'x', file: '/data/x.db' };
    expect(validateDraft(sqlite, driver('sqlite'))).toEqual({});
    expect(
      validateDraft({ ...sqlite, options: { ...sqlite.options, busyTimeoutMs: 'soon' } }, driver('sqlite')),
    ).toEqual({ 'options.busyTimeoutMs': 'connections.validation.number' });
    expect(validateDraft({ ...sqlite, file: null }, driver('sqlite'))).toEqual({
      file: 'connections.validation.required',
    });
  });

  it('checks SSH hops: a host or an alias, and the port range', () => {
    const hop = { alias: null, host: null, port: null, user: null, auth: 'auto' as const, keyFile: null };
    expect(validateDraft({ ...valid(), ssh: { hops: [hop] } }, driver('postgres'))).toEqual({
      'ssh.0.host': 'connections.validation.hopHost',
    });
    expect(
      validateDraft(
        { ...valid(), ssh: { hops: [{ ...hop, alias: 'bastion-eu', port: 99999 }] } },
        driver('postgres'),
      ),
    ).toEqual({ 'ssh.0.port': 'connections.validation.port' });
  });
});

describe('fieldKeyOf', () => {
  it('maps form controls to their validation keys', () => {
    expect(fieldKeyOf('connections.form.name')).toBe('name');
    expect(fieldKeyOf('connections.form.field.host')).toBe('host');
    expect(fieldKeyOf('connections.form.field.options.charset')).toBe('options.charset');
    expect(fieldKeyOf('connections.form.ssh.1.alias')).toBe('ssh.1.host');
    expect(fieldKeyOf('connections.form.ssh.1.host')).toBe('ssh.1.host');
    expect(fieldKeyOf('connections.form.ssh.0.port')).toBe('ssh.0.port');
    expect(fieldKeyOf('connections.form.ssh.0.user')).toBeNull();
    expect(fieldKeyOf('connections.form.save')).toBeNull();
    expect(fieldKeyOf(undefined)).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';

import { MANAGED_RUNTIME_KINDS } from '../managed';
import { SITES_METHODS } from '../methods';
import { BucketNameSchema, NativeEntitySchema, NewBucketNameSchema } from '../native';
import {
  LOCAL_S3_CREDENTIALS,
  NATIVE_SERVICE_ID_PATTERN,
  NATIVE_SERVICE_KINDS,
  SERVICE_KINDS,
  ServiceEnvLineSchema,
} from '../services';
import { SITES_REASONS } from '../sites';

// S3-compatible storage as a service (brief 2026-11-14, B8; 2.76.0): kind `s3`, from RustFS, natively where it has a
// build and as a generated Compose service otherwise; a fixed, public local key pair the .env lines may show; buckets
// as the service's entities.

const ENTITY_METHODS = [
  'sites.native.entities.list',
  'sites.native.entities.create',
  'sites.native.entities.empty',
  'sites.native.entities.remove',
] as const;

describe('the s3 service kind', () => {
  it('is a native kind, a generated Compose kind and a managed runtime, with ids like s3-1', () => {
    expect(NATIVE_SERVICE_KINDS).toContain('s3');
    expect(SERVICE_KINDS).toContain('s3');
    expect(MANAGED_RUNTIME_KINDS).toContain('s3');
    expect(NATIVE_SERVICE_ID_PATTERN.test('s3-1')).toBe(true);
    expect(NATIVE_SERVICE_ID_PATTERN.test('s3')).toBe(false);
  });

  it('shows the public local secret access key in its .env lines, and no other secret', () => {
    const line = (key: string, value: string) => ServiceEnvLineSchema.safeParse({ key, value }).success;
    expect(line('AWS_ACCESS_KEY_ID', LOCAL_S3_CREDENTIALS.accessKeyId)).toBe(true);
    expect(line('AWS_SECRET_ACCESS_KEY', LOCAL_S3_CREDENTIALS.secretAccessKey)).toBe(true);
    expect(line('AWS_SECRET_ACCESS_KEY', 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY')).toBe(false);
    expect(line('DB_PASSWORD', LOCAL_S3_CREDENTIALS.secretAccessKey)).toBe(false);
    expect(line('AWS_SECRET_ACCESS_KEY', '')).toBe(true);
  });
});

describe('buckets', () => {
  it('lists any name S3 allows', () => {
    for (const ok of ['abc', 'shop-uploads', 'my.bucket.2026', `a${'b'.repeat(61)}c`])
      expect(BucketNameSchema.safeParse(ok).success, ok).toBe(true);
    for (const bad of ['ab', 'Shop', '-shop', 'shop-', 'shop_uploads', `a${'b'.repeat(62)}c`, '../etc'])
      expect(BucketNameSchema.safeParse(bad).success, bad).toBe(false);
    expect(
      NativeEntitySchema.safeParse({ kind: 'bucket', name: 'shop', createdAt: '2026-11-14T10:00:00.000Z' })
        .success,
    ).toBe(true);
  });

  it('creates only names the service can’t refuse', () => {
    for (const bad of [
      'my..bucket',
      '192.168.1.10',
      'xn--shop',
      'sthree-shop',
      'shop-s3alias',
      'shop--ol-s3',
    ])
      expect(NewBucketNameSchema.safeParse(bad).success, bad).toBe(false);
    expect(NewBucketNameSchema.safeParse('shop-uploads').success).toBe(true);
  });

  it('are listed, created, emptied and removed on a native instance; empty and remove need the name typed', () => {
    for (const name of ENTITY_METHODS) expect(SITES_METHODS[name].impl, name).toBe('13.25');
    const target = { id: 's3-1', kind: 'bucket', name: 'shop' };
    expect(SITES_METHODS['sites.native.entities.create'].params.safeParse(target).success).toBe(true);
    expect(SITES_METHODS['sites.native.entities.empty'].params.safeParse(target).success).toBe(false);
    expect(
      SITES_METHODS['sites.native.entities.remove'].params.safeParse({ ...target, typed: 'shop' }).success,
    ).toBe(true);
    expect(SITES_METHODS['sites.native.entities.list'].params.safeParse({ id: 'disk-1' }).success).toBe(
      false,
    );
    expect(SITES_REASONS).toEqual(
      expect.arrayContaining(['serviceNotRunning', 'entityExists', 'entityNotFound', 'serviceRefused']),
    );
  });
});

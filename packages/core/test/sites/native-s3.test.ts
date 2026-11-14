import { createHash } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import type { OriginPort } from '@suite/rpc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { nativeEntities } from '#core/applets/sites/native/buckets';
import type { NativeContext } from '#core/applets/sites/native/config';
import { s3 } from '#core/applets/sites/native/s3';
import { signV4 } from '#core/applets/sites/native/s3-api';
import { localS3Keys, type LocalS3Keys } from '#core/applets/sites/native/s3-keys';
import { copyEnvLines } from '#core/applets/sites/services/copy-env';
import { createMemoryStore } from '#core/store/memory';

// S3-compatible storage (brief 2026-11-14, B8; 2.78.0; WP 13.25): RustFS on 127.0.0.1 with this computer's own key
// pair, its buckets through Signature Version 4 requests (a fake S3 server here: nothing is downloaded), and the
// .env lines' Copy, whose hidden secret key only the core fills in.

const KEYS: LocalS3Keys = {
  accessKeyId: 'AKLOCALS3ABCDEFGHIJK',
  secretAccessKey: 'SecretKey'.padEnd(40, '7'),
};
const origin = {} as OriginPort;
const signal = new AbortController().signal;

describe('Signature Version 4', () => {
  // AWS's own examples ("Authenticating Requests: Using the Authorization Header", Amazon S3 API reference).
  const AWS_KEYS = {
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  };
  const example = {
    host: 'examplebucket.s3.amazonaws.com',
    body: '',
    keys: AWS_KEYS,
    region: 'us-east-1',
    now: new Date('2013-05-24T00:00:00Z'),
  };

  it('signs GET Object as AWS’s example does', () => {
    const headers = signV4({
      ...example,
      method: 'GET',
      path: '/test.txt',
      query: [],
      headers: { range: 'bytes=0-9' },
    });
    expect(headers['authorization']).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
    );
    expect(headers).toMatchObject({ 'x-amz-date': '20130524T000000Z' });
    expect(headers).not.toHaveProperty('host');
  });

  it('signs a listing’s query as AWS’s example does', () => {
    const headers = signV4({
      ...example,
      method: 'GET',
      path: '/',
      query: [
        ['max-keys', '2'],
        ['prefix', 'J'],
      ],
      headers: {},
    });
    expect(headers['authorization']).toMatch(
      /Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7$/,
    );
  });
});

describe('the s3 kind', () => {
  const ctx = {
    id: 's3-1',
    bin: '/data/runtimes/s3/1.0.5/rustfs',
    data: '/data/sites/services/s3-1/data',
    port: 9100,
    uiPort: 9101,
    keys: KEYS,
  } as NativeContext;

  it('runs RustFS with its S3 API and console on 127.0.0.1 and its data folder as its one volume', () => {
    expect(s3.run(ctx)).toEqual([
      '/data/runtimes/s3/1.0.5/rustfs',
      'server',
      '--address',
      '127.0.0.1:9100',
      '--console-address',
      '127.0.0.1:9101',
      '/data/sites/services/s3-1/data',
    ]);
    expect(s3.stop(ctx)).toBeNull();
  });

  it('hands it this computer’s pair and no update check, and none of the user’s RUSTFS_ or MINIO_ variables', () => {
    const env = s3.env!(
      {
        PATH: '/usr/bin',
        RUSTFS_ADDRESS: '0.0.0.0:9000',
        rustfs_console_cors_allowed_origins: '*',
        MINIO_ROOT_PASSWORD: 'x',
      },
      ctx,
    );
    expect(env).toEqual({
      PATH: '/usr/bin',
      RUSTFS_CHECK_UPDATE: 'false',
      RUSTFS_ACCESS_KEY: KEYS.accessKeyId,
      RUSTFS_SECRET_KEY: KEYS.secretAccessKey,
    });
  });
});

describe('this computer’s S3 key pair', () => {
  const keyStore = () => {
    const store = createMemoryStore();
    const sealed: string[] = [];
    const keys = localS3Keys({
      store,
      encrypt: (plaintext) => {
        sealed.push(plaintext);
        return Promise.resolve({ ciphertext: `enc:${plaintext}`, backend: 'keychain' });
      },
      decrypt: ({ ciphertext }) => Promise.resolve(ciphertext.replace(/^enc:/, '')),
    });
    return { store, keys, sealed };
  };

  it('is made the first time it is asked for: 20 capitals and digits, and a secret of 40 letters and digits', async () => {
    const { store, keys } = keyStore();
    expect(keys.accessKeyId()).toBeNull();
    expect(await keys.secretKey()).toBeNull();
    const made = await keys.ensure();
    expect(made.accessKeyId).toMatch(/^[A-Z0-9]{20}$/);
    expect(made.secretAccessKey).toMatch(/^[A-Za-z0-9]{40}$/);
    expect(await keys.ensure()).toEqual(made);
    expect(keys.accessKeyId()).toBe(made.accessKeyId);
    expect(await keys.secretKey()).toBe(made.secretAccessKey);
    // Only main's ciphertext is stored.
    expect(store.localS3Keys.get()?.secret.ciphertext).toBe(`enc:${made.secretAccessKey}`);
  });

  it('differs from one computer to the next', async () => {
    const one = await keyStore().keys.ensure();
    const two = await keyStore().keys.ensure();
    expect(one.accessKeyId).not.toBe(two.accessKeyId);
    expect(one.secretAccessKey).not.toBe(two.secretAccessKey);
  });
});

/** A fake S3 server: buckets of objects (each with versions), and every request it was sent. */
function fakeS3() {
  const buckets = new Map<string, { createdAt: string; versions: { key: string; version: string }[] }>();
  const requests: { method: string; url: string; authorization: string; body: string }[] = [];
  /** An S3 error code each DeleteObjects answers for its first key, or null. */
  const state = { deleteError: null as string | null, keep: false };
  const xml = (response: http.ServerResponse, status: number, body: string) => {
    response.writeHead(status, { 'content-type': 'application/xml' });
    response.end(`<?xml version="1.0" encoding="UTF-8"?>${body}`);
  };
  const fail = (response: http.ServerResponse, status: number, code: string) =>
    xml(response, status, `<Error><Code>${code}</Code><Message>no</Message></Error>`);
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
    request.on('end', () => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      const authorization = request.headers.authorization ?? '';
      requests.push({ method: request.method ?? '', url: request.url ?? '', authorization, body });
      if (!authorization.startsWith(`AWS4-HMAC-SHA256 Credential=${KEYS.accessKeyId}/`))
        return fail(response, 403, 'InvalidAccessKeyId');
      const name = url.pathname.slice(1);
      const bucket = buckets.get(name);
      if (request.method === 'GET' && name === '')
        return xml(
          response,
          200,
          `<ListAllMyBucketsResult><Buckets>${[...buckets]
            .map(([n, b]) => `<Bucket><Name>${n}</Name><CreationDate>${b.createdAt}</CreationDate></Bucket>`)
            .join('')}</Buckets></ListAllMyBucketsResult>`,
        );
      if (request.method === 'PUT') {
        if (bucket) return fail(response, 409, 'BucketAlreadyOwnedByYou');
        buckets.set(name, { createdAt: '2026-11-14T10:00:00.000Z', versions: [] });
        return xml(response, 200, '');
      }
      if (!bucket) return fail(response, 404, 'NoSuchBucket');
      if (request.method === 'GET' && url.searchParams.has('versions'))
        // Two a page, so emptying takes more than one.
        return xml(
          response,
          200,
          `<ListVersionsResult>${bucket.versions
            .slice(0, 2)
            .map(
              (v) =>
                `<Version><Key>${v.key.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</Key><VersionId>${v.version}</VersionId></Version>`,
            )
            .join('')}</ListVersionsResult>`,
        );
      if (request.method === 'POST' && url.searchParams.has('delete')) {
        const md5 = createHash('md5').update(body).digest('base64');
        if (request.headers['content-md5'] !== md5) return fail(response, 400, 'BadDigest');
        const keys = [...body.matchAll(/<Key>(.*?)<\/Key>/g)].map((m) =>
          m[1]!.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'),
        );
        if (state.deleteError !== null)
          return xml(
            response,
            200,
            `<DeleteResult><Error><Key>${keys[0]}</Key><Code>${state.deleteError}</Code></Error></DeleteResult>`,
          );
        if (!state.keep) bucket.versions = bucket.versions.filter((v) => !keys.includes(v.key));
        return xml(response, 200, '<DeleteResult></DeleteResult>');
      }
      if (request.method === 'DELETE') {
        if (bucket.versions.length > 0) return fail(response, 409, 'BucketNotEmpty');
        buckets.delete(name);
        response.writeHead(204).end();
        return;
      }
      fail(response, 400, 'NotImplemented');
    });
  });
  return { server, buckets, requests, state };
}

describe('an S3 instance’s buckets', () => {
  let fake: ReturnType<typeof fakeS3>;
  let port = 0;
  beforeEach(async () => {
    fake = fakeS3();
    await new Promise<void>((resolve) => fake.server.listen(0, '127.0.0.1', resolve));
    port = (fake.server.address() as AddressInfo).port;
  });
  afterEach(() => new Promise<void>((resolve) => fake.server.close(() => resolve())));

  const entities = (running = true) => {
    const approvals: string[] = [];
    const service = nativeEntities({
      s3Port: (id) => (running ? Promise.resolve(port) : Promise.reject(new Error(`${id} isn't running`))),
      keys: () => Promise.resolve(KEYS),
      fetch: (url, init) => fetch(url, init),
      approve: (request) => {
        approvals.push(`${request.riskClass}:${request.target}`);
        return Promise.resolve();
      },
    });
    return { service, approvals };
  };
  const bucket = { id: 's3-1', kind: 'bucket', name: 'shop-uploads' } as const;
  const failure = (promise: Promise<unknown>) =>
    promise.then(
      () => null,
      (error: unknown) => error,
    );

  it('creates a bucket once the box allows it, and lists it', async () => {
    const { service, approvals } = entities();
    expect(await service.list('s3-1', signal)).toEqual([]);
    expect(await service.create(bucket, origin, signal)).toEqual({
      kind: 'bucket',
      name: 'shop-uploads',
      createdAt: '2026-11-14T10:00:00.000Z',
    });
    expect(approvals).toEqual(['execute:s3-1/shop-uploads']);
    expect((await service.list('s3-1', signal)).map((b) => b.name)).toEqual(['shop-uploads']);
    expect(await failure(service.create(bucket, origin, signal))).toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'entityExists' },
    });
    // Every request was signed with this computer's pair, and none carried its secret key.
    expect(fake.requests.every((r) => !JSON.stringify(r).includes(KEYS.secretAccessKey))).toBe(true);
  });

  it('empties a bucket of every object version, page by page, once its name is typed', async () => {
    const { service, approvals } = entities();
    fake.buckets.set('shop-uploads', {
      createdAt: '2026-11-01T09:00:00.000Z',
      versions: [
        { key: 'a.jpg', version: 'v1' },
        { key: 'a.jpg', version: 'v2' },
        { key: 'r&d/<plan>.txt', version: 'null' },
      ],
    });
    expect(await failure(service.drop({ ...bucket, typed: 'shop' }, false, origin, signal))).toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(approvals).toEqual([]);
    await service.drop({ ...bucket, typed: 'shop-uploads' }, false, origin, signal);
    expect(approvals).toEqual(['destructive:s3-1/shop-uploads']);
    expect(fake.buckets.get('shop-uploads')?.versions).toEqual([]);
    const deletes = fake.requests.filter((r) => r.method === 'POST');
    expect(deletes).toHaveLength(2);
    // A key is escaped in the XML; an unversioned object is deleted without a version id.
    expect(deletes[1]!.body).toBe(
      '<Delete><Quiet>true</Quiet><Object><Key>r&amp;d/&lt;plan&gt;.txt</Key></Object></Delete>',
    );
  });

  it('removes a bucket with everything in it, and says when there is none to remove', async () => {
    const { service } = entities();
    fake.buckets.set('shop-uploads', {
      createdAt: '2026-11-01T09:00:00.000Z',
      versions: [{ key: 'a', version: 'v1' }],
    });
    await service.drop({ ...bucket, typed: 'shop-uploads' }, true, origin, signal);
    expect(fake.buckets.has('shop-uploads')).toBe(false);
    expect(
      await failure(service.drop({ ...bucket, typed: 'shop-uploads' }, true, origin, signal)),
    ).toMatchObject({
      code: 'NOT_FOUND',
      data: { reason: 'entityNotFound' },
    });
  });

  it('names only S3’s error code when the instance refuses, and never anything else it said', async () => {
    const { service } = entities();
    fake.buckets.set('shop-uploads', {
      createdAt: '2026-11-01T09:00:00.000Z',
      versions: [{ key: 'a', version: 'v1' }],
    });
    fake.state.deleteError = 'AccessDenied';
    expect(
      await failure(service.drop({ ...bucket, typed: 'shop-uploads' }, false, origin, signal)),
    ).toMatchObject({
      code: 'IO_ERROR',
      message: 'RustFS answered AccessDenied',
      data: { reason: 'serviceRefused' },
    });
    fake.state.deleteError = 'Not a code: secret-ish text';
    expect(
      await failure(service.drop({ ...bucket, typed: 'shop-uploads' }, false, origin, signal)),
    ).toMatchObject({
      message: 'RustFS answered with an error',
    });
    // A delete that answers well but keeps the objects stops at the next page, not ten thousand pages later.
    fake.state.deleteError = null;
    fake.state.keep = true;
    expect(
      await failure(service.drop({ ...bucket, typed: 'shop-uploads' }, false, origin, signal)),
    ).toMatchObject({
      data: { reason: 'serviceRefused' },
    });
    const stopped = entities(false).service;
    await expect(stopped.list('s3-1', signal)).rejects.toThrow("s3-1 isn't running");
  });
});

describe('copying .env lines', () => {
  const lines = [
    { key: 'AWS_ACCESS_KEY_ID', value: KEYS.accessKeyId },
    { key: 'AWS_SECRET_ACCESS_KEY', value: '', hidden: true as const },
    { key: 'AWS_ENDPOINT', value: 'http://127.0.0.1:9000' },
  ];

  it('fills the hidden secret key here and hands the whole text to main’s clipboard', async () => {
    const copySecret = vi.fn(() => Promise.resolve(true));
    const copied = await copyEnvLines(
      lines,
      { s3Keys: { secretKey: () => Promise.resolve(KEYS.secretAccessKey) }, copySecret },
      signal,
    );
    expect(copied).toEqual({ copied: true });
    expect(copySecret).toHaveBeenCalledWith(
      `AWS_ACCESS_KEY_ID=${KEYS.accessKeyId}\nAWS_SECRET_ACCESS_KEY=${KEYS.secretAccessKey}\nAWS_ENDPOINT=http://127.0.0.1:9000`,
      signal,
    );
  });

  it('refuses a hidden key it holds no value for, or before the pair is made; a failed clipboard is copied: false', async () => {
    const copySecret = vi.fn(() => Promise.reject(new Error('no clipboard')));
    const deps = { s3Keys: { secretKey: () => Promise.resolve(KEYS.secretAccessKey) }, copySecret };
    await expect(
      copyEnvLines([{ key: 'DB_PASSWORD', value: '', hidden: true }], deps, signal),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(
      copyEnvLines(lines, { ...deps, s3Keys: { secretKey: () => Promise.resolve(null) } }, signal),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(await copyEnvLines(lines, deps, signal)).toEqual({ copied: false });
  });
});

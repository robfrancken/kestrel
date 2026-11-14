import { createHash, createHmac } from 'node:crypto';

import { LOCAL_S3_REGION, type SitesReason, type SuiteErrorCode } from '@suite/contracts';

import { sitesError } from '../view';
import { boundedText, type LoopbackFetch } from './loopback';
import type { LocalS3Keys } from './s3-keys';

// The S3 calls behind an S3 service's buckets (B8, WP 13.25): list them, create one, empty one and remove one, against
// the instance's own listener on 127.0.0.1, signed with AWS Signature Version 4 and this computer's pair. Bucket names
// passed the contract's pattern, so they go in a path as they are; object keys travel only in XML, escaped. Answers are
// read to a cap and parsed by tag, never evaluated; an error answer names only its S3 code, which must look like one.

export interface S3Target {
  port: number;
  keys: LocalS3Keys;
  fetch: LoopbackFetch;
  /** The signing time; default now. */
  now?: () => Date;
}

export interface S3Bucket {
  name: string;
  createdAt: string | null;
}

/** RustFS lists 1,000 buckets or object versions in well under this. */
const MAX_ANSWER_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 30_000;
/** Emptying stops after this many pages, each of up to 1,000 objects, rather than run on. */
const MAX_PAGES = 10_000;
const EMPTY_SHA256 = createHash('sha256').update('').digest('hex');

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
const hmac = (key: Buffer | string, text: string): Buffer =>
  createHmac('sha256', key).update(text, 'utf8').digest();

/** RFC 3986 encoding, as SigV4 wants it (encodeURIComponent leaves !'()* alone). */
const encode = (text: string): string =>
  encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export interface SignInput {
  method: string;
  host: string;
  path: string;
  query: readonly (readonly [string, string])[];
  headers: Readonly<Record<string, string>>;
  body: string;
  keys: LocalS3Keys;
  region: string;
  now: Date;
}

/** The request's headers with SigV4's `x-amz-date`, `x-amz-content-sha256` and `authorization` added. */
export function signV4(input: SignInput): Record<string, string> {
  const amzDate = input.now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
  const day = amzDate.slice(0, 8);
  const payload = input.body === '' ? EMPTY_SHA256 : sha256(input.body);
  const headers: Record<string, string> = {
    ...Object.fromEntries(
      Object.entries(input.headers).map(([key, value]) => [key.toLowerCase(), value.trim()]),
    ),
    host: input.host,
    'x-amz-content-sha256': payload,
    'x-amz-date': amzDate,
  };
  const names = Object.keys(headers).sort();
  const canonical = [
    input.method,
    input.path.split('/').map(encode).join('/'),
    [...input.query]
      .map(([key, value]) => `${encode(key)}=${encode(value)}`)
      .sort()
      .join('&'),
    ...names.map((name) => `${name}:${headers[name]}`),
    '',
    names.join(';'),
    payload,
  ].join('\n');
  const scope = `${day}/${input.region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const key = hmac(
    hmac(hmac(hmac(`AWS4${input.keys.secretAccessKey}`, day), input.region), 's3'),
    'aws4_request',
  );
  const signature = createHmac('sha256', key).update(toSign, 'utf8').digest('hex');
  const { host: _host, ...sent } = headers;
  void _host;
  return {
    ...sent,
    authorization: `AWS4-HMAC-SHA256 Credential=${input.keys.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`,
  };
}

const ENTITIES: Readonly<Record<string, string>> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

/** An XML text node's characters. */
function unescapeXml(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|lt|gt|amp|quot|apos);/g, (whole, name: string) => {
    if (name.startsWith('#x')) return String.fromCodePoint(Number.parseInt(name.slice(2), 16));
    if (name.startsWith('#')) return String.fromCodePoint(Number(name.slice(1)));
    return ENTITIES[name] ?? whole;
  });
}

const escapeXml = (text: string): string =>
  text.replace(/[<>&"']/g, (c) => `&${Object.keys(ENTITIES).find((name) => ENTITIES[name] === c)};`);

/** The bodies of every `<tag>…</tag>`: S3 never nests a tag in one of its own name. */
const elements = (xml: string, tag: string): string[] =>
  [...xml.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))].map((match) => match[1]!);

const textOf = (xml: string, tag: string): string | null => {
  const found = elements(xml, tag)[0];
  return found === undefined ? null : unescapeXml(found);
};

/** S3's error codes this view names, by the reason they are. */
const REASONS: Readonly<Record<string, { code: SuiteErrorCode; reason: SitesReason }>> = {
  BucketAlreadyOwnedByYou: { code: 'INVALID_INPUT', reason: 'entityExists' },
  BucketAlreadyExists: { code: 'INVALID_INPUT', reason: 'entityExists' },
  NoSuchBucket: { code: 'NOT_FOUND', reason: 'entityNotFound' },
};

function refused(code: string | null): Error {
  const named = code !== null && /^[A-Za-z]{1,64}$/.test(code) ? code : null;
  const known = named === null ? undefined : REASONS[named];
  if (known) return sitesError(known.code, `RustFS answered ${named}`, known.reason);
  return sitesError('IO_ERROR', `RustFS answered ${named ?? 'with an error'}`, 'serviceRefused');
}

async function call(
  target: S3Target,
  request: {
    method: string;
    path: string;
    query?: readonly (readonly [string, string])[];
    headers?: Record<string, string>;
    body?: string;
  },
  signal: AbortSignal,
): Promise<string> {
  const query = request.query ?? [];
  const body = request.body ?? '';
  const host = `127.0.0.1:${target.port}`;
  const headers = signV4({
    method: request.method,
    host,
    path: request.path,
    query,
    headers: request.headers ?? {},
    body,
    keys: target.keys,
    region: LOCAL_S3_REGION,
    now: target.now?.() ?? new Date(),
  });
  const search = query.map(([key, value]) => `${encode(key)}=${encode(value)}`).join('&');
  let response: Response;
  try {
    response = await target.fetch(`http://${host}${request.path}${search === '' ? '' : `?${search}`}`, {
      method: request.method,
      headers,
      ...(body === '' ? {} : { body }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw sitesError('IO_ERROR', 'RustFS didn’t answer on 127.0.0.1', 'serviceRefused');
  }
  const text = await boundedText(response, MAX_ANSWER_BYTES);
  if (!response.ok) throw refused(text === null ? null : textOf(text, 'Code'));
  if (text === null) throw sitesError('IO_ERROR', 'RustFS’s answer was too long', 'serviceRefused');
  return text;
}

export async function listBuckets(target: S3Target, signal: AbortSignal): Promise<S3Bucket[]> {
  const xml = await call(target, { method: 'GET', path: '/' }, signal);
  return elements(xml, 'Bucket').flatMap((bucket) => {
    const name = textOf(bucket, 'Name');
    return name === null ? [] : [{ name, createdAt: textOf(bucket, 'CreationDate') }];
  });
}

export async function createBucket(target: S3Target, name: string, signal: AbortSignal): Promise<void> {
  await call(target, { method: 'PUT', path: `/${name}` }, signal);
}

/**
 * Deletes every object in the bucket, each version and delete marker of a versioned one: a page of versions, then one
 * DeleteObjects for it, until a page comes back empty. An object version S3 refuses to delete stops it, and so does a
 * page that comes back as it was: what was deleted is still there.
 */
export async function emptyBucket(target: S3Target, name: string, signal: AbortSignal): Promise<void> {
  let previous: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const xml = await call(
      target,
      {
        method: 'GET',
        path: `/${name}`,
        query: [
          ['versions', ''],
          ['max-keys', '1000'],
        ],
      },
      signal,
    );
    const objects = [...elements(xml, 'Version'), ...elements(xml, 'DeleteMarker')].flatMap((entry) => {
      const key = textOf(entry, 'Key');
      const version = textOf(entry, 'VersionId');
      return key === null ? [] : [{ key, version: version === null || version === 'null' ? null : version }];
    });
    if (objects.length === 0) return;
    const listed = JSON.stringify(objects);
    if (listed === previous)
      throw sitesError('IO_ERROR', `RustFS kept what it deleted from ${name}`, 'serviceRefused');
    previous = listed;
    const body = `<Delete><Quiet>true</Quiet>${objects
      .map(
        ({ key, version }) =>
          `<Object><Key>${escapeXml(key)}</Key>${version === null ? '' : `<VersionId>${escapeXml(version)}</VersionId>`}</Object>`,
      )
      .join('')}</Delete>`;
    const answer = await call(
      target,
      {
        method: 'POST',
        path: `/${name}`,
        query: [['delete', '']],
        headers: {
          'content-type': 'application/xml',
          'content-md5': createHash('md5').update(body, 'utf8').digest('base64'),
        },
        body,
      },
      signal,
    );
    const failed = elements(answer, 'Error')[0];
    if (failed !== undefined) throw refused(textOf(failed, 'Code'));
  }
  throw sitesError('IO_ERROR', `${name} still had objects after ${MAX_PAGES} pages`, 'serviceRefused');
}

export async function deleteBucket(target: S3Target, name: string, signal: AbortSignal): Promise<void> {
  await call(target, { method: 'DELETE', path: `/${name}` }, signal);
}

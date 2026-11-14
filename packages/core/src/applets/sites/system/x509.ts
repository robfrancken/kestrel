import { createHash, randomBytes, sign, type KeyObject } from 'node:crypto';

// The local CA's certificates (sites Phase 3 plan §3.2.3): a small DER writer for exactly three shapes, all ECDSA
// P-256 with SHA-256. A root and an intermediate are CAs (path length 1 and 0) whose names are limited to `test` and
// `localhost` (critical name constraints, Q6), with every IP address excluded, so even a stolen intermediate key can't
// sign for a real domain or an address. Both also name serverAuth as their only extended key usage, so a certificate
// they chain to serves TLS and nothing else where trust has no per-purpose setting (Windows' CurrentUser\Root, the Linux
// bundle). A leaf names its sites only in its subject alternative names and serves TLS. Plus the few reads the CA needs
// back: a certificate's subject, a key's identifier, and PEM framing.

const OID = {
  ecdsaWithSha256: '1.2.840.10045.4.3.2',
  commonName: '2.5.4.3',
  subjectKeyId: '2.5.29.14',
  keyUsage: '2.5.29.15',
  subjectAltName: '2.5.29.17',
  basicConstraints: '2.5.29.19',
  nameConstraints: '2.5.29.30',
  authorityKeyId: '2.5.29.35',
  extKeyUsage: '2.5.29.37',
  serverAuth: '1.3.6.1.5.5.7.3.1',
};

/** The dNSName subtrees both CA certificates permit. */
const PERMITTED = ['test', 'localhost'];
/**
 * The iPAddress subtrees both exclude: all of IPv4 and IPv6 (address and mask, all zero). DNS subtrees constrain only
 * DNS names (RFC 5280 §4.2.1.10), so without these a leaf could name any IP address (CA/Browser Forum 7.1.2.5).
 */
const EXCLUDED_IPS = [Buffer.alloc(8), Buffer.alloc(32)];

function length(size: number): Buffer {
  if (size < 0x80) return Buffer.from([size]);
  const bytes: number[] = [];
  for (let rest = size; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest % 256);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

const tlv = (tag: number, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
};
const sequence = (...parts: Buffer[]): Buffer => tlv(0x30, ...parts);
const boolean = (value: boolean): Buffer => tlv(0x01, Buffer.from([value ? 0xff : 0]));
/** A non-negative integer below 128. */
const small = (value: number): Buffer => tlv(0x02, Buffer.from([value]));
const octets = (bytes: Buffer): Buffer => tlv(0x04, bytes);
const bits = (bytes: Buffer, unused = 0): Buffer => tlv(0x03, Buffer.from([unused]), bytes);
const dnsName = (name: string): Buffer => tlv(0x82, Buffer.from(name, 'ascii'));

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
/** An IP address, as a SAN names one: dotted IPv4, or IPv6 (a DNS name never holds a colon). */
const isIpAddress = (name: string): boolean => IPV4.test(name) || name.includes(':');

/** An IPv4 or IPv6 address's bytes (no embedded IPv4 in IPv6). */
function ipBytes(address: string): Buffer {
  if (IPV4.test(address)) return Buffer.from(address.split('.').map(Number));
  const [head = '', tail] = address.split('::');
  const groups = (part: string) => (part === '' ? [] : part.split(':'));
  const left = groups(head);
  const right = tail === undefined ? [] : groups(tail);
  const all = [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right];
  const bytes = Buffer.alloc(16);
  all.forEach((group, index) => bytes.writeUInt16BE(Number.parseInt(group, 16), index * 2));
  return bytes;
}

/** A SAN entry: an IP address as iPAddress, anything else as dNSName. */
const generalName = (name: string): Buffer => (isIpAddress(name) ? tlv(0x87, ipBytes(name)) : dnsName(name));

function oid(dotted: string): Buffer {
  const [first = 0, second = 0, ...rest] = dotted.split('.').map(Number);
  const bytes = [first * 40 + second];
  for (const arc of rest) {
    const chunk = [arc & 0x7f];
    for (let high = arc >>> 7; high > 0; high >>>= 7) chunk.unshift(0x80 | (high & 0x7f));
    bytes.push(...chunk);
  }
  return tlv(0x06, Buffer.from(bytes));
}

/** UTCTime through 2049, GeneralizedTime after (RFC 5280 §4.1.2.5), to the second. */
function time(date: Date): Buffer {
  const digits = date.toISOString().slice(0, 19).replace(/[-:T]/g, '');
  return date.getUTCFullYear() < 2050
    ? tlv(0x17, Buffer.from(`${digits.slice(2)}Z`, 'ascii'))
    : tlv(0x18, Buffer.from(`${digits}Z`, 'ascii'));
}

/** 16 random bytes, positive and with no leading zero byte, so DER keeps all 16. */
function serial(): Buffer {
  const bytes = randomBytes(16);
  bytes[0] = bytes[0]! & 0x7f || 0x01;
  return tlv(0x02, bytes);
}

const extension = (id: string, critical: boolean, value: Buffer): Buffer =>
  sequence(oid(id), ...(critical ? [boolean(true)] : []), octets(value));

/** A Name with one common name, or the empty Name (a leaf's). */
export const nameDer = (commonName: string | null): Buffer =>
  commonName === null
    ? sequence()
    : sequence(tlv(0x31, sequence(oid(OID.commonName), tlv(0x0c, Buffer.from(commonName, 'utf8')))));

/** One DER element at `offset`: its tag, where its content starts, and where it ends. */
function element(der: Buffer, offset: number): { tag: number; start: number; end: number } {
  const tag = der[offset] ?? 0;
  const first = der[offset + 1] ?? 0;
  if (first < 0x80) return { tag, start: offset + 2, end: offset + 2 + first };
  const count = first & 0x7f;
  let size = 0;
  for (let index = 0; index < count; index += 1) size = size * 256 + (der[offset + 2 + index] ?? 0);
  return { tag, start: offset + 2 + count, end: offset + 2 + count + size };
}

/** The elements inside a constructed element's content. */
function children(
  der: Buffer,
  outer = element(der, 0),
): { tag: number; start: number; end: number; raw: Buffer }[] {
  const found = [];
  for (let offset = outer.start; offset < outer.end;) {
    const inner = element(der, offset);
    found.push({ ...inner, raw: der.subarray(offset, inner.end) });
    offset = inner.end;
  }
  return found;
}

/** RFC 5280 §4.2.1.2 method 1: the SHA-1 of the key's subjectPublicKey bits. */
export function keyId(publicKey: KeyObject): Buffer {
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const [, key] = children(spki);
  return createHash('sha1')
    .update(spki.subarray((key?.start ?? 0) + 1, key?.end))
    .digest();
}

/** Each PEM certificate in `text`, framing included, without the line break after it. */
export function splitPem(text: string): string[] {
  return text.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ?? [];
}

export function pemToDer(pem: string): Buffer {
  const [first = ''] = splitPem(pem);
  return Buffer.from(first.replace(/-----(?:BEGIN|END) CERTIFICATE-----|\s/g, ''), 'base64');
}

const toPem = (der: Buffer): string =>
  `-----BEGIN CERTIFICATE-----\n${der.toString('base64').replace(/.{1,64}/g, '$&\n')}-----END CERTIFICATE-----\n`;

/** A certificate's subject Name, as DER: what a certificate it issues names as its issuer, byte for byte. */
export function subjectName(pem: string): Buffer {
  const der = pemToDer(pem);
  const [tbs] = children(der);
  if (tbs === undefined) throw new Error('Not a certificate');
  const fields = children(der, tbs);
  // [0] version, serial, signature algorithm, issuer, validity, subject.
  const subject = fields[(fields[0]?.tag === 0xa0 ? 1 : 0) + 4];
  if (subject === undefined) throw new Error('Not a certificate');
  return Buffer.from(subject.raw);
}

export interface CertificateSpec {
  profile: 'root' | 'intermediate' | 'leaf';
  /** The common name, or null for a leaf, which names its sites only in `names`. */
  subject: string | null;
  /** The issuer's subject Name (DER): a root's own (`nameDer(subject)`), else subjectName(issuer). */
  issuer: Buffer;
  notBefore: Date;
  notAfter: Date;
  publicKey: KeyObject;
  /** For the authority key identifier; null for a root, which signs itself. */
  issuerPublicKey: KeyObject | null;
  signingKey: KeyObject;
  /** A leaf's names: DNS names, or IP addresses (which issueLeaf never asks for, and both CA certificates exclude). */
  names?: readonly string[];
}

function extensionsOf(spec: CertificateSpec): Buffer[] {
  const authority =
    spec.issuerPublicKey === null
      ? []
      : [extension(OID.authorityKeyId, false, sequence(tlv(0x80, keyId(spec.issuerPublicKey))))];
  if (spec.profile === 'leaf')
    return [
      extension(OID.basicConstraints, true, sequence()),
      // digitalSignature (bit 0).
      extension(OID.keyUsage, true, bits(Buffer.from([0x80]), 7)),
      extension(OID.extKeyUsage, false, sequence(oid(OID.serverAuth))),
      // Critical, as RFC 5280 §4.2.1.6 requires when the subject is empty.
      extension(OID.subjectAltName, true, sequence(...(spec.names ?? []).map(generalName))),
      ...authority,
    ];
  const pathLength = spec.profile === 'root' ? 1 : 0;
  return [
    extension(OID.basicConstraints, true, sequence(boolean(true), small(pathLength))),
    // keyCertSign (bit 5) and cRLSign (bit 6).
    extension(OID.keyUsage, true, bits(Buffer.from([0x06]), 1)),
    extension(OID.extKeyUsage, false, sequence(oid(OID.serverAuth))),
    extension(
      OID.nameConstraints,
      true,
      sequence(
        tlv(0xa0, ...PERMITTED.map((name) => sequence(dnsName(name)))),
        tlv(0xa1, ...EXCLUDED_IPS.map((range) => sequence(tlv(0x87, range)))),
      ),
    ),
    extension(OID.subjectKeyId, false, octets(keyId(spec.publicKey))),
    ...authority,
  ];
}

/** Builds and signs one certificate: PEM. */
export function buildCertificate(spec: CertificateSpec): string {
  const algorithm = sequence(oid(OID.ecdsaWithSha256));
  const tbs = sequence(
    tlv(0xa0, small(2)),
    serial(),
    algorithm,
    spec.issuer,
    sequence(time(spec.notBefore), time(spec.notAfter)),
    nameDer(spec.subject),
    spec.publicKey.export({ type: 'spki', format: 'der' }),
    tlv(0xa3, sequence(...extensionsOf(spec))),
  );
  const signature = sign('sha256', tbs, { key: spec.signingKey, dsaEncoding: 'der' });
  return toPem(sequence(tbs, algorithm, bits(signature)));
}

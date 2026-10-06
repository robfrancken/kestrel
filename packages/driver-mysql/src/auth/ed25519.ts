import { createHash } from 'node:crypto';

import type { AuthPlugin } from 'mysql2';

// MariaDB's client_ed25519 authentication plugin (WP 1.2 item 2). The server sends a 32-byte scramble and expects an
// Ed25519 signature of it. MariaDB derives the secret scalar from SHA-512 of the password itself (of any length),
// where standard Ed25519 hashes a 32-byte seed, so Node's crypto.sign can't produce it: the curve arithmetic below
// follows MariaDB's ref10 `crypto_sign` (plugin/auth_ed25519/ref10/sign.c) with BigInt, and only SHA-512 comes from
// node:crypto. The LGPL package @coresql/mysql2-auth-ed25519 is ruled out by the licence policy (spec 04 §7).
// The arithmetic isn't constant-time; it runs once per login on the user's own machine.

const P = 2n ** 255n - 19n;
const L = 2n ** 252n + 27742317777372353535851937790883648493n;
const mod = (a: bigint, m = P): bigint => {
  const r = a % m;
  return r < 0n ? r + m : r;
};

function pow(base: bigint, exponent: bigint): bigint {
  let result = 1n;
  let b = mod(base);
  let e = exponent;
  while (e > 0n) {
    if (e & 1n) result = mod(result * b);
    b = mod(b * b);
    e >>= 1n;
  }
  return result;
}
const invert = (a: bigint): bigint => pow(a, P - 2n);

const D = mod(-121665n * invert(121666n));
const D2 = mod(2n * D);

/** A point in extended coordinates (X:Y:Z:T), x = X/Z, y = Y/Z, xy = T/Z. */
type Point = readonly [bigint, bigint, bigint, bigint];

const BX = 15112221349535400772501151409588531511454012693041857206046113283949847762202n;
const BY = 46316835694926478169428394003475163141307993866256225615783033603165251855960n;
const BASE: Point = [BX, BY, 1n, mod(BX * BY)];
const IDENTITY: Point = [0n, 1n, 1n, 0n];

function add([x1, y1, z1, t1]: Point, [x2, y2, z2, t2]: Point): Point {
  const a = mod((y1 - x1) * (y2 - x2));
  const b = mod((y1 + x1) * (y2 + x2));
  const c = mod(t1 * D2 * t2);
  const d = mod(z1 * 2n * z2);
  const e = b - a;
  const f = d - c;
  const g = d + c;
  const h = b + a;
  return [mod(e * f), mod(g * h), mod(f * g), mod(e * h)];
}

function multiplyBase(scalar: bigint): Point {
  let result = IDENTITY;
  let addend = BASE;
  let k = scalar;
  while (k > 0n) {
    if (k & 1n) result = add(result, addend);
    addend = add(addend, addend);
    k >>= 1n;
  }
  return result;
}

const toLittleEndian = (n: bigint): Buffer => {
  const out = Buffer.alloc(32);
  let v = n;
  for (let i = 0; i < 32; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
};
const fromLittleEndian = (bytes: Uint8Array): bigint => {
  let n = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i] ?? 0);
  return n;
};

function encode([x, y, z]: Point): Buffer {
  const zi = invert(z);
  const out = toLittleEndian(mod(y * zi));
  if (mod(x * zi) & 1n) out[31] = (out[31] ?? 0) | 0x80;
  return out;
}

const sha512 = (...parts: Uint8Array[]): Buffer => {
  const hash = createHash('sha512');
  for (const part of parts) hash.update(part);
  return hash.digest();
};

/** The clamped secret scalar and the nonce prefix, from SHA-512 of the password. */
function expand(password: Uint8Array): { scalar: bigint; prefix: Buffer } {
  const az = sha512(password);
  az[0] = (az[0] ?? 0) & 248;
  az[31] = ((az[31] ?? 0) & 63) | 64;
  return { scalar: fromLittleEndian(az.subarray(0, 32)), prefix: az.subarray(32, 64) };
}

/** The public key MariaDB stores for a password (`SHOW CREATE USER` prints it in base64). */
export function ed25519PublicKey(password: Uint8Array): Buffer {
  return encode(multiplyBase(expand(password).scalar));
}

/** The 64-byte signature R ‖ S of `message`, as MariaDB's client computes it. */
export function ed25519Sign(password: Uint8Array, message: Uint8Array): Buffer {
  const { scalar, prefix } = expand(password);
  const publicKey = encode(multiplyBase(scalar));
  const r = mod(fromLittleEndian(sha512(prefix, message)), L);
  const R = encode(multiplyBase(r));
  const k = mod(fromLittleEndian(sha512(R, publicKey, message)), L);
  const S = mod(r + k * scalar, L);
  return Buffer.concat([R, toLittleEndian(S)]);
}

const SCRAMBLE_BYTES = 32;

/** mysql2 `authPlugins.client_ed25519`. */
export function ed25519AuthPlugin(): AuthPlugin {
  return ({ connection }) =>
    (data) => {
      const password = Buffer.from(String(connection.config.password ?? ''), 'utf8');
      return ed25519Sign(password, data.subarray(0, SCRAMBLE_BYTES));
    };
}

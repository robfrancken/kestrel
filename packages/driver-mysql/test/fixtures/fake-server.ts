import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Duplex } from 'node:stream';
import tls from 'node:tls';

// A protocol-level fake MySQL server for the cleartext guard (WP 5.19 plan §3.11): it sends a v10 handshake (offering
// TLS when it has a certificate), upgrades on an SSL request, answers the client's handshake with an auth switch to
// `mysql_clear_password` (as RDS does for an IAM user), records what the client answers and whether that came over TLS,
// then says OK. It serves nothing after sign-in.

const CAPABILITIES =
  0x1 | // LONG_PASSWORD
  0x2 | // FOUND_ROWS
  0x4 | // LONG_FLAG
  0x8 | // CONNECT_WITH_DB
  0x200 | // PROTOCOL_41
  0x2000 | // TRANSACTIONS
  0x8000 | // SECURE_CONNECTION
  0x20000 | // MULTI_RESULTS
  0x80000 | // PLUGIN_AUTH
  0x100000 | // CONNECT_ATTRS
  0x200000; // PLUGIN_AUTH_LENENC_CLIENT_DATA
const SSL = 0x800;
const SSL_REQUEST_LENGTH = 32;

export interface CleartextReply {
  /** The client's answer to the auth switch. */
  data: Buffer;
  /** Whether it came over TLS. */
  tls: boolean;
}

export interface FakeMysql {
  port: number;
  replies: CleartextReply[];
  /** How many auth switches it sent: one per client that got as far as signing in. */
  switches(): number;
  close(): Promise<void>;
}

/** Whether this machine has an openssl to make the server's certificate with. */
export function hasOpenssl(): boolean {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** A throwaway self-signed certificate for 127.0.0.1, made with the system's openssl in a temp folder. */
export function selfSigned(): { cert: string; key: string } {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-fake-mysql-'));
  try {
    const [cert, key] = [path.join(dir, 'cert.pem'), path.join(dir, 'key.pem')];
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:prime256v1',
        '-nodes',
        '-days',
        '1',
      ].concat(['-subj', '/CN=127.0.0.1', '-keyout', key, '-out', cert]),
      { stdio: 'ignore' },
    );
    return { cert: readFileSync(cert, 'utf8'), key: readFileSync(key, 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const packet = (seq: number, payload: Buffer): Buffer => {
  const header = Buffer.alloc(4);
  header.writeUIntLE(payload.length, 0, 3);
  header[3] = seq & 0xff;
  return Buffer.concat([header, payload]);
};

function handshake(withTls: boolean): Buffer {
  const caps = CAPABILITIES | (withTls ? SSL : 0);
  const fixed = Buffer.alloc(1 + 2 + 2 + 1 + 10);
  fixed[0] = 0x21; // utf8_general_ci
  fixed.writeUInt16LE(0x0002, 1); // SERVER_STATUS_AUTOCOMMIT
  fixed.writeUInt16LE(caps >>> 16, 3);
  fixed[5] = 21; // auth plugin data length
  const lower = Buffer.alloc(2);
  lower.writeUInt16LE(caps & 0xffff, 0);
  return Buffer.concat([
    Buffer.from([10]),
    Buffer.from('8.0.36-fake\0'),
    Buffer.from([1, 0, 0, 0]), // connection id
    Buffer.alloc(8, 0x41), // auth-plugin-data-part-1
    Buffer.from([0]),
    lower,
    fixed,
    Buffer.concat([Buffer.alloc(12, 0x42), Buffer.from([0])]), // auth-plugin-data-part-2
    Buffer.from('mysql_native_password\0'),
  ]);
}

const AUTH_SWITCH = Buffer.concat([Buffer.from([0xfe]), Buffer.from('mysql_clear_password\0')]);
const OK = Buffer.from([0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00]);

/**
 * Reads MySQL packets from `stream` one at a time; `on` gets each payload and its sequence id. The returned stop ends
 * reading and answers the bytes after the last packet (a TLS ClientHello that came with the SSL request).
 */
function readPackets(stream: Duplex, on: (payload: Buffer, seq: number) => void): () => Buffer {
  let buffered = Buffer.alloc(0);
  let stopped = false;
  const listener = (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk]);
    while (!stopped && buffered.length >= 4) {
      const length = buffered.readUIntLE(0, 3);
      if (buffered.length < 4 + length) return;
      const seq = buffered[3] ?? 0;
      const payload = buffered.subarray(4, 4 + length);
      buffered = buffered.subarray(4 + length);
      on(payload, seq);
    }
  };
  stream.on('data', listener);
  return () => {
    stopped = true;
    stream.off('data', listener);
    return buffered;
  };
}

/** `raw` as a plain Duplex that first replays `rest`, so a TLSSocket can take it over mid-stream. */
function replaying(raw: net.Socket, rest: Buffer): Duplex {
  const duplex = new Duplex({
    read: () => undefined,
    write: (chunk: Buffer, _encoding, done) => raw.write(chunk, () => done()),
    final: (done) => raw.end(() => done()),
  });
  if (rest.length > 0) duplex.push(rest);
  raw.on('data', (chunk: Buffer) => duplex.push(chunk));
  raw.on('end', () => duplex.push(null));
  return duplex;
}

/** Starts the fake on 127.0.0.1; with `certificate`, it offers TLS. */
export async function startFakeMysql(certificate: { cert: string; key: string } | null): Promise<FakeMysql> {
  const replies: CleartextReply[] = [];
  let switches = 0;
  const sockets = new Set<net.Socket>();
  const server = net.createServer((raw) => {
    sockets.add(raw);
    raw.on('error', () => undefined);
    raw.on('close', () => sockets.delete(raw));
    let stage: 'handshake' | 'switched' | 'done' = 'handshake';
    const serve = (stream: Duplex, secure: boolean) => {
      const stop = readPackets(stream, (payload, seq) => {
        if (stage === 'handshake' && certificate && !secure && payload.length === SSL_REQUEST_LENGTH) {
          const rest = stop();
          const upgraded = new tls.TLSSocket(replaying(raw, rest), {
            isServer: true,
            cert: certificate.cert,
            key: certificate.key,
          });
          upgraded.on('error', () => undefined);
          serve(upgraded, true);
          return;
        }
        if (stage === 'handshake') {
          stage = 'switched';
          switches++;
          stream.write(packet(seq + 1, AUTH_SWITCH));
        } else if (stage === 'switched') {
          stage = 'done';
          replies.push({ data: Buffer.from(payload), tls: secure });
          stream.write(packet(seq + 1, OK));
        }
      });
    };
    serve(raw, false);
    raw.write(packet(0, handshake(certificate !== null)));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as net.AddressInfo).port,
    replies,
    switches: () => switches,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

// 2-hop SSH checks: bastion-a (each auth method) → bastion-b (key) → the private databases.
import { readFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';

import { TOTP } from 'otpauth';
import ssh2 from 'ssh2';

import {
  BASTION_A,
  BASTION_B,
  GENERATED_DIR,
  PRIVATE_DATABASES,
  testCredentials,
} from '../src/environment.js';
import { selectOne } from './db-checks.mjs';

const credentials = testCredentials();
const totp = new TOTP({ secret: credentials.totpSecret, digits: 6, period: 30, algorithm: 'SHA1' });

/** @param {string} file */
const key = (file) => readFileSync(path.join(GENERATED_DIR, 'ssh', file));

/**
 * Accepts only the host keys the generator created for this bastion.
 * @param {string} bastion
 */
function hostKeyVerifier(bastion) {
  const dir = path.join(GENERATED_DIR, 'hostkeys', bastion);
  const accepted = ['ssh_host_ed25519_key.pub', 'ssh_host_rsa_key.pub'].map(
    (file) => readFileSync(path.join(dir, file), 'utf8').trim().split(/\s+/)[1],
  );
  return (/** @type {Buffer} */ hostKey) => accepted.includes(Buffer.from(hostKey).toString('base64'));
}

/** Answers the PAM prompts of the two-factor user: password, then the current TOTP code. */
function answerPrompts(_name, _instructions, _lang, prompts, finish) {
  finish(
    prompts.map((prompt) => (/code/i.test(prompt.prompt) ? totp.generate() : credentials.twoFactorPassword)),
  );
}

/**
 * @param {Record<string, unknown>} config
 * @param {(key: Buffer) => boolean} verify
 * @param {boolean} [keyboard]
 * @returns {Promise<InstanceType<typeof ssh2.Client>>}
 */
function connectSsh(config, verify, keyboard = false) {
  return new Promise((resolve, reject) => {
    const client = new ssh2.Client();
    client.once('ready', () => resolve(client));
    client.once('error', reject);
    if (keyboard) client.on('keyboard-interactive', answerPrompts);
    client.connect({ readyTimeout: 30_000, hostVerifier: verify, ...config });
  });
}

/** A stream through `client` to host:port. */
function forwardStream(client, host, port) {
  return new Promise((resolve, reject) => {
    client.forwardOut('127.0.0.1', 0, host, port, (error, stream) =>
      error ? reject(error) : resolve(stream),
    );
  });
}

/** A local TCP port that forwards every connection through `client` to host:port. */
function listenForward(client, host, port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => {
      client.forwardOut('127.0.0.1', socket.remotePort ?? 0, host, port, (error, stream) => {
        if (error) {
          socket.destroy(error);
          return;
        }
        socket.pipe(stream).pipe(socket);
      });
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('could not open a local forwarding port'));
        return;
      }
      resolve({
        port: address.port,
        close: () => new Promise((done) => server.close(() => done(undefined))),
      });
    });
  });
}

const METHODS = [
  { name: 'password', config: { username: credentials.sshUser, password: credentials.sshPassword } },
  { name: 'ed25519 key', config: { username: credentials.sshUser, privateKey: key('id_ed25519') } },
  { name: 'RSA key', config: { username: credentials.sshUser, privateKey: key('id_rsa') } },
  {
    name: 'passphrase-protected key',
    config: {
      username: credentials.sshUser,
      privateKey: key('id_ed25519_encrypted'),
      passphrase: credentials.keyPassphrase,
    },
  },
  {
    name: 'keyboard-interactive with a one-time code',
    config: { username: credentials.twoFactorUser, tryKeyboard: true },
    keyboard: true,
  },
];

/** @param {(typeof METHODS)[number]} method */
async function checkPrivateDatabasesVia(method) {
  const hopA = await connectSsh(
    { host: BASTION_A.host, port: BASTION_A.port, ...method.config },
    hostKeyVerifier('bastion-a'),
    method.keyboard,
  );
  try {
    const sock = await forwardStream(hopA, BASTION_B.host, BASTION_B.port);
    const hopB = await connectSsh(
      { sock, username: credentials.sshUser, privateKey: key('id_ed25519') },
      hostKeyVerifier('bastion-b'),
    );
    try {
      for (const db of PRIVATE_DATABASES) {
        const forward = await listenForward(hopB, db.host, db.port);
        try {
          await selectOne({ ...db, host: '127.0.0.1', port: forward.port });
        } finally {
          await forward.close();
        }
      }
    } finally {
      hopB.end();
    }
  } finally {
    hopA.end();
  }
}

export function sshChecks() {
  return METHODS.map((method) => ({
    name: `pg-private and mysql-private through bastion-a → bastion-b (${method.name})`,
    run: () => checkPrivateDatabasesVia(method),
  }));
}

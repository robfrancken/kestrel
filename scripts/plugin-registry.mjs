#!/usr/bin/env node
// The driver registry's maintainer tool (WP 5.2 §3.2): a maintainer's tool, never shipped, plain node:crypto.
//
//   keygen <folder>                         an Ed25519 key pair: the private key as encrypted PKCS#8 PEM (AES-256-CBC),
//                                           readable by its owner only; prints the public key and keyId for keys.json
//   sign <index.json> --key <pem>           writes registry.json beside the list, carrying its exact text and its
//                                           signature over the domain prefix and that text's UTF-8 bytes
//   verify <registry.json> [--keys <file>]  checks a registry.json as the core checks a newly fetched one, against
//                                           keys.json (default: the core's built-in packages/core/src/plugins/registry/keys.json)
//   check <index.json>                      the core's own schema, cross-checks and trust prompt limits, through Vitest
//                                           (test/plugins/vitest.config.ts), with the path in SUITE_REGISTRY_INDEX
//
// A passphrase comes from the terminal only, without echo: never from an argument or the environment, and never
// printed. When stdin isn't a terminal (the tool's own tests), it is read a line at a time from stdin. The envelope's
// rules mirror openSignedRegistry (packages/core/src/plugins/registry/signature.ts), and the tests check a file this
// tool signs against that function.
import { spawnSync } from 'node:child_process';
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
} from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KEYS_FILE = path.join(root, 'packages/core/src/plugins/registry/keys.json');

/** The domain prefix (signature.ts REGISTRY_PREFIX): a registry key signs nothing else. */
const REGISTRY_PREFIX = 'suite-driver-registry/index/v1\n';
const MAX_INDEX_BYTES = 4 * 1024 * 1024;
const MAX_REGISTRY_BYTES = MAX_INDEX_BYTES + 1024;
const SIGNATURE_BYTES = 64;
/** PKCS#8's default PBKDF2 is weak against a short passphrase (the approval's "Also"). */
const MIN_PASSPHRASE = 20;
/** Ed25519's SPKI DER prefix (keys.ts): the 32 raw key bytes follow it. */
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const USAGE = `Usage: pnpm plugins:registry keygen <folder>
       pnpm plugins:registry sign <index.json> --key <pem>
       pnpm plugins:registry verify <registry.json> [--keys <keys.json>]
       pnpm plugins:registry check <index.json>`;

/** A refusal: its message is printed and the tool exits 1. Never holds a passphrase. */
class Refused extends Error {}

/** The base64 of a public key's 32 raw bytes. */
function rawPublicKey(publicKey) {
  const der = publicKey.export({ format: 'der', type: 'spki' });
  if (der.length !== SPKI_PREFIX.length + 32 || !der.subarray(0, SPKI_PREFIX.length).equals(SPKI_PREFIX))
    throw new Refused('The key isn’t an Ed25519 key.');
  return der.subarray(SPKI_PREFIX.length).toString('base64');
}

/** keys.ts keyIdOf: the first 16 hex characters of the SHA-256 of the raw key. */
const keyIdOf = (publicKey) =>
  createHash('sha256').update(Buffer.from(publicKey, 'base64')).digest('hex').slice(0, 16);

/** The bytes the signature covers (signature.ts signedMessage). */
const signedMessage = (indexText) => Buffer.from(REGISTRY_PREFIX + indexText, 'utf8');

/** A node:crypto public key from keys.json's base64, or null when it isn't 32 bytes of canonical base64. */
function publicKeyObject(publicKey) {
  const raw = Buffer.from(publicKey, 'base64');
  if (raw.length !== 32 || raw.toString('base64') !== publicKey) return null;
  try {
    return createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: 'der', type: 'spki' });
  } catch {
    return null;
  }
}

/** Whether `keys` is a list keys.ts would load (parseRegistryKeys): known statuses, ids that match their keys, no repeat. */
function validKeys(keys) {
  return (
    Array.isArray(keys) &&
    keys.every(
      (key) =>
        key !== null &&
        typeof key === 'object' &&
        Object.keys(key).sort().join() === 'keyId,publicKey,status' &&
        ['active', 'next', 'retired', 'revoked'].includes(key.status) &&
        typeof key.publicKey === 'string' &&
        publicKeyObject(key.publicKey) !== null &&
        key.keyId === keyIdOf(key.publicKey),
    ) &&
    new Set(keys.map((key) => key.keyId)).size === keys.length
  );
}

/**
 * Checks registry.json's bytes as openSignedRegistry does for a newly fetched list (an `active` or `next` key only).
 * Answers the keyId and the index text; throws Refused naming the REGISTRY_PROBLEMS reason.
 */
function openRegistry(file, keys) {
  if (file.byteLength > MAX_REGISTRY_BYTES) throw new Refused('tooLarge: the file is over 4 MiB + 1 KiB.');
  let outer;
  try {
    outer = JSON.parse(Buffer.from(file).toString('utf8'));
  } catch {
    throw new Refused('invalid: the file isn’t valid JSON.');
  }
  const envelope =
    outer !== null &&
    typeof outer === 'object' &&
    !Array.isArray(outer) &&
    Object.keys(outer).sort().join() === 'format,index,keyId,signature' &&
    outer.format === 1 &&
    typeof outer.keyId === 'string' &&
    /^[0-9a-f]{16}$/.test(outer.keyId) &&
    typeof outer.signature === 'string' &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(outer.signature) &&
    Buffer.from(outer.signature, 'base64').length === SIGNATURE_BYTES &&
    typeof outer.index === 'string' &&
    !/\p{Cs}/u.test(outer.index) &&
    Buffer.byteLength(outer.index, 'utf8') <= MAX_INDEX_BYTES;
  if (!envelope)
    throw new Refused(
      'invalid: the envelope isn’t { format: 1, keyId, signature, index } with no other field.',
    );
  const key = keys.find((candidate) => candidate.keyId === outer.keyId);
  if (!key) throw new Refused(`unknownKey: keys.json has no key ${outer.keyId}.`);
  if (key.status === 'revoked') throw new Refused(`keyRevoked: the key ${outer.keyId} is revoked.`);
  if (key.status === 'retired') throw new Refused(`keyRetired: the key ${outer.keyId} is retired.`);
  const publicKey = publicKeyObject(key.publicKey);
  const ok =
    publicKey !== null &&
    verify(null, signedMessage(outer.index), publicKey, Buffer.from(outer.signature, 'base64'));
  if (!ok) throw new Refused('signatureInvalid: the signature doesn’t match the index text.');
  return { keyId: outer.keyId, indexText: outer.index };
}

/** Reads a terminal line without echo; Ctrl-C or Ctrl-D refuses. */
function readHiddenLine(prompt) {
  const { stdin, stderr } = process;
  stderr.write(prompt);
  return new Promise((resolve, reject) => {
    let line = '';
    const finish = (error) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off('data', onData);
      stderr.write('\n');
      if (error) reject(error);
      else resolve(line);
    };
    const onData = (chunk) => {
      for (const char of chunk.toString('utf8')) {
        if (char === '\r' || char === '\n') return finish();
        if (char === '\u0003' || char === '\u0004') return finish(new Refused('Cancelled.'));
        if (char === '\u007f' || char === '\b') line = [...line].slice(0, -1).join('');
        else line += char;
      }
    };
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', onData);
  });
}

/** The lines of a stdin that isn't a terminal, read once. */
let pipedLines;
async function readPipedLine() {
  if (pipedLines === undefined) {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    pipedLines = Buffer.concat(chunks).toString('utf8').split(/\r?\n/);
  }
  const line = pipedLines.shift();
  if (line === undefined) throw new Refused('No passphrase on stdin.');
  return line;
}

/** A passphrase, from the terminal without echo (or stdin's next line when it isn't a terminal). */
const readPassphrase = (prompt) => (process.stdin.isTTY ? readHiddenLine(prompt) : readPipedLine());

/**
 * Splits `args` into positionals and `--name value` options, allowing only `allowed`. Any option or extra argument that
 * could carry a passphrase is refused without being repeated.
 */
function parseArgs(args, { positionals: count, allowed = [] }) {
  const positionals = [];
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (/^--?pass/i.test(arg))
      throw new Refused('A passphrase is read from the terminal, never from an argument or the environment.');
    if (arg.startsWith('-')) {
      const name = arg.replace(/^--?/, '');
      if (!allowed.includes(name) || i + 1 >= args.length) throw new Refused(`Unknown option.\n${USAGE}`);
      options[name] = args[++i];
    } else positionals.push(arg);
  }
  if (positionals.length > count)
    throw new Refused(
      'Too many arguments. A passphrase is read from the terminal, never from an argument or the environment.',
    );
  if (positionals.length < count) throw new Refused(USAGE);
  return { positionals, options };
}

async function keygen(args) {
  const {
    positionals: [folder],
  } = parseArgs(args, { positionals: 1 });
  const passphrase = await readPassphrase(
    `Passphrase for the new key (at least ${MIN_PASSPHRASE} characters): `,
  );
  if ([...passphrase].length < MIN_PASSPHRASE)
    throw new Refused(`The passphrase must be at least ${MIN_PASSPHRASE} characters.`);
  if ((await readPassphrase('The same passphrase again: ')) !== passphrase)
    throw new Refused('The passphrases don’t match.');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const raw = rawPublicKey(publicKey);
  const keyId = keyIdOf(raw);
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase });
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const file = path.join(folder, `registry-key-${keyId}.pem`);
  // `wx`: never over an existing key.
  await writeFile(file, pem, { mode: 0o600, flag: 'wx' });
  console.log(`Wrote the private key to ${file}. Keep it offline, with one backup.`);
  console.log('Add this entry to packages/core/src/plugins/registry/keys.json (status "active" or "next"):');
  console.log(JSON.stringify({ keyId, publicKey: raw, status: 'active' }, null, 2));
}

async function signIndex(args) {
  const {
    positionals: [indexFile],
    options,
  } = parseArgs(args, { positionals: 1, allowed: ['key'] });
  if (!options.key) throw new Refused(USAGE);
  const indexText = await readFile(indexFile, 'utf8');
  if (Buffer.byteLength(indexText, 'utf8') > MAX_INDEX_BYTES) throw new Refused('The list is over 4 MiB.');
  try {
    JSON.parse(indexText);
  } catch {
    throw new Refused('The list isn’t valid JSON. Run `pnpm plugins:registry check` on it first.');
  }
  const pem = await readFile(options.key, 'utf8');
  if (!pem.includes('-----BEGIN ENCRYPTED PRIVATE KEY-----'))
    throw new Refused('The key isn’t an encrypted PKCS#8 key from `pnpm plugins:registry keygen`.');
  const passphrase = await readPassphrase('Passphrase for the key: ');
  let privateKey;
  try {
    privateKey = createPrivateKey({ key: pem, format: 'pem', passphrase });
  } catch {
    throw new Refused('The key couldn’t be decrypted: is the passphrase right?');
  }
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Refused('The key isn’t an Ed25519 key.');
  const publicKey = rawPublicKey(createPublicKey(privateKey));
  const keyId = keyIdOf(publicKey);
  const signature = sign(null, signedMessage(indexText), privateKey).toString('base64');
  const registry = `${JSON.stringify({ format: 1, keyId, signature, index: indexText }, null, 2)}\n`;
  // The file the core will fetch must open with the key that made it.
  openRegistry(Buffer.from(registry, 'utf8'), [{ keyId, publicKey, status: 'active' }]);
  const out = path.join(path.dirname(indexFile), 'registry.json');
  await writeFile(out, registry);
  console.log(`Wrote ${out}, signed by ${keyId}.`);
}

async function verifyRegistry(args) {
  const {
    positionals: [file],
    options,
  } = parseArgs(args, { positionals: 1, allowed: ['keys'] });
  const keysFile = options.keys ?? KEYS_FILE;
  let keys;
  try {
    keys = JSON.parse(await readFile(keysFile, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') throw error;
    keys = null;
  }
  if (!validKeys(keys))
    throw new Refused(
      `${keysFile} isn’t a list of keys the app would load: each { keyId, publicKey, status } with a known status and the key's own id, once.`,
    );
  const { keyId } = openRegistry(await readFile(file), keys);
  console.log(`${file} verifies: signed by ${keyId}.`);
}

function check(args) {
  const {
    positionals: [indexFile],
  } = parseArgs(args, { positionals: 1 });
  const list = path.resolve(indexFile);
  if (!existsSync(list)) throw new Refused(`${indexFile} doesn’t exist.`);
  const result = spawnSync(
    process.execPath,
    [path.join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--config', 'test/plugins/vitest.config.ts'],
    { cwd: root, stdio: 'inherit', env: { ...process.env, SUITE_REGISTRY_INDEX: list } },
  );
  return result.status ?? 1;
}

async function main([command, ...args]) {
  try {
    if (command === 'keygen') await keygen(args);
    else if (command === 'sign') await signIndex(args);
    else if (command === 'verify') await verifyRegistry(args);
    else if (command === 'check') process.exitCode = check(args);
    else {
      console.error(USAGE);
      process.exitCode = 2;
    }
  } catch (error) {
    if (!(error instanceof Refused) && error?.code !== 'ENOENT' && error?.code !== 'EEXIST') throw error;
    console.error(error instanceof Refused ? error.message : `${error.code}: ${error.path ?? ''}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main(process.argv.slice(2));

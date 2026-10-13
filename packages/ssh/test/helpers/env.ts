import { execFileSync, spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { BASTION_A, BASTION_B, COMPOSE_PROJECT, GENERATED_DIR, testCredentials } from '@suite/test-env';

import type { ResolvedSshHop, SshTunnelOptions } from '../../src/types';

// The shared Docker test environment (test/env/README.md), as the SSH integration tests use it.

export const credentials = testCredentials();
export { BASTION_A, BASTION_B, COMPOSE_PROJECT };

export const keyPath = (name: 'id_ed25519' | 'id_rsa' | 'id_ed25519_encrypted') =>
  path.join(GENERATED_DIR, 'ssh', name);

/** The base64 keys the generator made for a bastion, read now (a host-key swap changes them). */
export function bastionHostKeys(bastion: 'bastion-a' | 'bastion-b'): string[] {
  const dir = path.join(GENERATED_DIR, 'hostkeys', bastion);
  return ['ssh_host_ed25519_key.pub', 'ssh_host_rsa_key.pub'].map(
    (file) => readFileSync(path.join(dir, file), 'utf8').trim().split(/\s+/)[1] ?? '',
  );
}

/** RFC 6238 TOTP (SHA-1, 6 digits, 30 s), as pam_google_authenticator checks it. */
export function totp(secretBase32: string, now = Date.now()): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const char of secretBase32.replace(/=+$/, '').toUpperCase()) {
    bits += alphabet.indexOf(char).toString(2).padStart(5, '0');
  }
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 1000 / 30)));
  const digest = createHmac('sha1', key).update(counter).digest();
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f;
  const code = (digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(code).padStart(6, '0');
}

/** Answers suite2fa's PAM prompts: its password, then the current one-time code. */
export const answerTwoFactor: SshTunnelOptions['keyboardInteractive'] = (_hop, request) =>
  Promise.resolve(
    request.prompts.map(({ prompt }) =>
      /code/i.test(prompt) ? totp(credentials.totpSecret) : credentials.twoFactorPassword,
    ),
  );

export const bastionA = (fields: Partial<ResolvedSshHop> = {}): ResolvedSshHop => ({
  host: BASTION_A.host,
  port: BASTION_A.port,
  user: credentials.sshUser,
  auth: 'key',
  keyFiles: [keyPath('id_ed25519')],
  agent: null,
  ...fields,
});

export const bastionB = (fields: Partial<ResolvedSshHop> = {}): ResolvedSshHop => ({
  host: BASTION_B.host,
  port: BASTION_B.port,
  user: credentials.sshUser,
  auth: 'key',
  keyFiles: [keyPath('id_ed25519')],
  agent: null,
  ...fields,
});

export interface TestAgent {
  socket: string;
  stop(): void;
}

/** A private ssh-agent holding the unencrypted ed25519 test key, or null (with the reason) when unavailable. */
export function startAgent(): TestAgent | { unavailable: string } {
  if (process.platform === 'win32') return { unavailable: 'ssh-agent sockets are not used on Windows' };
  const probe = spawnSync('ssh-agent', ['-k'], { encoding: 'utf8' });
  if (probe.error !== undefined) return { unavailable: 'ssh-agent is not installed' };
  const dir = mkdtempSync(path.join(os.tmpdir(), 'suite-agent-'));
  const socket = path.join(dir, 'agent.sock');
  const output = execFileSync('ssh-agent', ['-a', socket, '-s'], { encoding: 'utf8' });
  const pid = /SSH_AGENT_PID=(\d+)/.exec(output)?.[1];
  const env = { ...process.env, SSH_AUTH_SOCK: socket };
  execFileSync('ssh-add', [keyPath('id_ed25519')], { env, stdio: 'ignore' });
  return {
    socket,
    stop: () => {
      if (pid !== undefined) {
        try {
          process.kill(Number(pid));
        } catch {
          // Already gone.
        }
      }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** `docker compose -p suite-test <args>`. */
export function compose(args: string[]): void {
  execFileSync('docker', ['compose', '-p', COMPOSE_PROJECT, ...args], { stdio: 'ignore' });
}

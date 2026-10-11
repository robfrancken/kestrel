import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type { CoreClient } from '@suite/rpc';

import { testEnv } from './test-env';

// Host-key prompts for the Docker bastions (WP 2.9 item 2). The core asks the window that opened the connection;
// these helpers answer for the core client, accepting only the keys `pnpm test:env:up` generated.

/** 'SHA256:' and the unpadded base64 SHA-256 of a key blob, as `ssh-keygen -l` prints it and the core reports it. */
export function fingerprintSha256(keyBase64: string): string {
  const digest = createHash('sha256').update(Buffer.from(keyBase64, 'base64')).digest('base64');
  return `SHA256:${digest.replace(/=+$/, '')}`;
}

/** `host:port` as the core reports it → the SHA-256 fingerprints of that bastion's host keys. */
export async function bastionFingerprints(): Promise<Map<string, string[]>> {
  const { BASTION_A, BASTION_B, testEnvHome } = await testEnv();
  const read = (service: string): string[] => {
    const dir = path.join(testEnvHome(), 'hostkeys', service);
    return readdirSync(dir)
      .filter((file) => file.endsWith('.pub'))
      .map((file) =>
        fingerprintSha256(readFileSync(path.join(dir, file), 'utf8').trim().split(/\s+/)[1] ?? ''),
      );
  };
  return new Map([
    [`${BASTION_A.host}:${BASTION_A.port}`, read(BASTION_A.service)],
    [`${BASTION_B.host}:${BASTION_B.port}`, read(BASTION_B.service)],
  ]);
}

export interface HostKeyAnswers {
  /** The `host:port` of every key accepted so far, in order. */
  hosts(): string[];
  /** Stops answering. */
  stop(): void;
}

/**
 * Answers the core client's host-key prompts until stopped: a known bastion key is accepted (once, by default),
 * anything else is rejected.
 */
export async function answerHostKeys(
  core: CoreClient,
  options: { decision?: 'acceptOnce' | 'acceptAndSave'; expected?: Map<string, string[]> } = {},
): Promise<HostKeyAnswers> {
  const expected = options.expected ?? (await bastionFingerprints());
  const accepted: string[] = [];
  const off = core.on('prompt.request', (prompt) => {
    if (prompt.kind !== 'hostKey') return;
    const host = `${prompt.host}:${prompt.port}`;
    const known = expected.get(host)?.includes(prompt.fingerprintSha256) ?? false;
    if (known) accepted.push(host);
    void core.prompts.respond({
      promptId: prompt.promptId,
      response: { kind: 'hostKey', decision: known ? (options.decision ?? 'acceptOnce') : 'reject' },
    });
  });
  return { hosts: () => [...accepted], stop: off };
}

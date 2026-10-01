#!/usr/bin/env node
// Gives a bastion new host keys, so clients that saved the old key see "host key changed" (used by WP 1.5 tests).
import path from 'node:path';

import { assertComposeAvailable, compose, ensureSuccess, ownerEnv } from '../src/compose.js';
import { GENERATED_DIR } from '../src/environment.js';
import { withLock } from '../src/lock.js';

const bastion = process.argv[2] ?? 'bastion-a';
if (bastion !== 'bastion-a' && bastion !== 'bastion-b') {
  console.error('Usage: pnpm test:env:swap-host-key [bastion-a|bastion-b]');
  process.exit(2);
}
assertComposeAvailable();
try {
  await withLock(path.join(GENERATED_DIR, '.lock'), () => {
    const swap = compose(['--profile', 'setup', 'run', '--rm', 'init', 'swap-host-keys', bastion], {
      env: ownerEnv(),
    });
    ensureSuccess(swap, 'Generating new host keys');
    ensureSuccess(compose(['restart', bastion]), `Restarting ${bastion}`);
  });
  console.log(
    `${bastion} has new host keys. Clients that saved the old key must now report a host key mismatch.`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

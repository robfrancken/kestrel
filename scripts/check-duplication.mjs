#!/usr/bin/env node
// Fails when shipped TypeScript and Vue duplicate more than scripts/duplication.mjs allows (part of `pnpm lint`).
// jscpd runs offline: a Rust binary from its platform package, without its optional networked analyses.
import { fileURLToPath } from 'node:url';

import { evaluate, scan } from './duplication.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
try {
  const verdict = evaluate(scan(root));
  if (verdict.ok) {
    console.log(verdict.summary);
  } else {
    console.error(
      `${verdict.summary} Remove the duplication, or record why it is intentional in scripts/duplication.mjs.`,
    );
    for (const clone of verdict.clones) console.error(`  ${clone}`);
    process.exitCode = 1;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

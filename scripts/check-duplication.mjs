#!/usr/bin/env node
// Fails when shipped TypeScript and Vue duplicate more than scripts/duplication.mjs allows (part of `pnpm lint`).
// jscpd runs offline: a Rust binary from its platform package, without its optional networked analyses.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { evaluate, jscpdArgs } from './duplication.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const jscpd = createRequire(import.meta.url).resolve('jscpd/run-jscpd.js');
const outputDir = mkdtempSync(path.join(os.tmpdir(), 'suite-jscpd-'));
try {
  const result = spawnSync(process.execPath, [jscpd, ...jscpdArgs(root, outputDir)], {
    cwd: root,
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    console.error(result.error?.message || result.stderr || result.stdout || 'jscpd failed');
    process.exitCode = result.status ?? 1;
  } else {
    const verdict = evaluate(JSON.parse(readFileSync(path.join(outputDir, 'jscpd-report.json'), 'utf8')));
    if (verdict.ok) {
      console.log(verdict.summary);
    } else {
      console.error(
        `${verdict.summary} Remove the duplication, or record why it is intentional in scripts/duplication.mjs.`,
      );
      for (const clone of verdict.clones) console.error(`  ${clone}`);
      process.exitCode = 1;
    }
  }
} finally {
  rmSync(outputDir, { recursive: true, force: true });
}

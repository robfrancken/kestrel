// The duplication gate in `pnpm lint` (scripts/check-duplication.mjs): jscpd over shipped TypeScript and Vue. Tests,
// fixtures and generated code are left out, duplication that is there on purpose is recorded below with its reason,
// and the rest must stay at or under THRESHOLD.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

/** What jscpd scans: the shipped source of every package and app, relative to the repository root. */
export const PATTERN = '{packages,apps}/*/src/**/*.{ts,vue}';

/** jscpd's formats for PATTERN: a .vue file's template and style count as html and css. */
export const FORMATS = ['typescript', 'vue'];

/**
 * Files left out (globs on the repository-relative path), each with its reason. Files ignored by git are left out
 * too.
 * @type {Readonly<Record<string, string>>}
 */
export const IGNORED = {
  '**/__tests__/**': 'tests',
  '**/test/**': 'tests',
  '**/*.test.ts': 'tests',
  '**/*.spec.ts': 'tests',
  '**/*.e2e.ts': 'end-to-end tests',
  '**/fixtures/**': 'test and demo data',
  '**/*.d.ts': 'type declarations',
  'packages/ui-kit/src/ui/**': "generated: the shadcn-vue CLI's output, never edited by hand (spec 03 §2.1)",
  'packages/ui-kit/src/common/**':
    'generated: `pnpm ui:wrap` writes every Common* wrapper from one template (spec 03 §2.3)',
  'packages/driver-api/src/conformance/**':
    'test tooling: the driver conformance suite runs only under Vitest',
};

/**
 * Pairs of folders whose clones of each other are intentional, each with its reason. Clones inside one folder, or
 * with any other folder, still count.
 * @type {readonly { folders: readonly [string, string], reason: string }[]}
 */
export const ISOLATED = [
  {
    folders: ['packages/core/src', 'packages/mock-core/src'],
    reason: 'the mock core re-implements the core for the browser, and may not import it (suite/boundaries)',
  },
  {
    folders: ['packages/driver-api/src', 'packages/mock-core/src'],
    reason:
      "the mock core's in-memory database mirrors the fake driver, which it may not import (suite/boundaries)",
  },
  {
    folders: ['packages/driver-sqlite/src', 'packages/mock-core/src'],
    reason:
      "the mock core's in-memory SQL mirrors the SQLite dialect, which it may not import (suite/boundaries)",
  },
  {
    folders: ['packages/app/src', 'packages/mock-core/src'],
    reason: 'shipped app code may not import the mock core, which is test tooling there (suite/boundaries)',
  },
  {
    folders: ['packages/app/src', 'packages/core/src'],
    reason:
      'the renderer may not import the core; a predicate both need belongs in @suite/contracts, a frozen ' +
      'contract package (02-contracts §12)',
  },
  {
    folders: ['packages/driver-mysql/src', 'packages/driver-postgres/src'],
    reason:
      'drivers may not import each other; their shared URL and error parsing belongs in @suite/driver-api, a ' +
      'frozen contract package (02-contracts §12), so it moves there in a contract PR',
  },
  {
    folders: ['packages/driver-duckdb/src', 'packages/driver-postgres/src'],
    reason:
      "DuckDB's SQL follows Postgres's for browsing and row changes, and drivers may not import each other " +
      '(WP 5.4 plan §2.9), as with MySQL and Postgres above',
  },
  {
    folders: ['apps/desktop/src/main', 'packages/core/src'],
    reason:
      "the main-process logger mirrors the core's: the main bundle doesn't load @suite/core, whose only entry is " +
      'the whole core, which runs in its own utility process',
  },
];

/**
 * The most duplication allowed, as a percentage of scanned lines: 0.41% when the gate was added (0.84% before the
 * triage that fixed copies and recorded the entries above). Lower it as duplication goes; never raise it to make a
 * change pass.
 */
export const THRESHOLD = 0.5;

/**
 * jscpd's arguments for the gate: scan the working directory, which must be the repository root, and write the JSON
 * report into `outputDir`. jscpd matches the ignore globs against the paths it walks, so they must be relative: from
 * an absolute root, the glob for `test` folders matches every file of a checkout inside a `test/` folder (a worktree
 * such as `worktrees/<repo>/test/parallel-browser`). A scan that finds no file fails rather than passes.
 * @param {string} outputDir
 */
export function jscpdArgs(outputDir) {
  return [
    '--no-tips',
    '--silent',
    '--fail-on-empty',
    '--format',
    FORMATS.join(','),
    '--pattern',
    PATTERN,
    '--ignore',
    Object.keys(IGNORED).join(','),
    '--skip-isolated',
    ISOLATED.map(({ folders }) => folders.join('|')).join(','),
    '--reporters',
    'json',
    '--output',
    outputDir,
    '.',
  ];
}

/**
 * @typedef {{ name: string, start: number, end: number }} CloneFile
 * @typedef {{ format: string, lines: number, firstFile: CloneFile, secondFile: CloneFile }} Clone
 * @typedef {{ duplicates: Clone[], statistics: { total: { clones: number, duplicatedLines: number, lines: number,
 *   percentage: number } } }} Report
 */

/**
 * Runs jscpd over the checkout at `root`, from `root`, and returns its JSON report. Throws when jscpd fails, or finds
 * no file to scan.
 * @param {string} root
 * @returns {Report}
 */
export function scan(root) {
  const jscpd = createRequire(import.meta.url).resolve('jscpd/run-jscpd.js');
  const outputDir = mkdtempSync(path.join(os.tmpdir(), 'suite-jscpd-'));
  try {
    const result = spawnSync(process.execPath, [jscpd, ...jscpdArgs(outputDir)], {
      cwd: root,
      encoding: 'utf8',
    });
    if (result.status !== 0)
      throw new Error(result.error?.message || result.stderr || result.stdout || 'jscpd failed');
    return JSON.parse(readFileSync(path.join(outputDir, 'jscpd-report.json'), 'utf8'));
  } finally {
    rmSync(outputDir, { recursive: true, force: true });
  }
}

/**
 * The gate's verdict on a jscpd JSON report: a summary line, and the clones (largest first) when it fails.
 * @param {Report} report
 * @param {number} [threshold]
 * @returns {{ ok: boolean, summary: string, clones: string[] }}
 */
export function evaluate(report, threshold = THRESHOLD) {
  const { clones, duplicatedLines, lines, percentage } = report.statistics.total;
  const ok = percentage <= threshold;
  const summary =
    `Duplication: ${percentage.toFixed(2)}% of ${lines} lines (${duplicatedLines} lines in ${clones} clones), ` +
    `threshold ${threshold}%.`;
  const where = (/** @type {CloneFile} */ file) => `${file.name}:${file.start}-${file.end}`;
  return {
    ok,
    summary,
    clones: ok
      ? []
      : [...report.duplicates]
          .sort((a, b) => b.lines - a.lines)
          .map((clone) => `${clone.lines} lines: ${where(clone.firstFile)} = ${where(clone.secondFile)}`),
  };
}

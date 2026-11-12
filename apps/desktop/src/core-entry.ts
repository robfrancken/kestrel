import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  adoptHostPath,
  coreTempDir,
  currentSandbox,
  enableQueryTimings,
  keyIdOf,
  queryTimings,
  startCore,
  useTestGitHub,
  useTestGitLab,
} from '@suite/core';
import { installRecorder, listLoopbackConnections } from '@suite/egress/testing';
import Database from 'better-sqlite3';

import { parseCoreArgs } from './main/core-args';
import {
  SHUTDOWN_MESSAGE,
  TEST_QUERY_TIMINGS_MESSAGE,
  TEST_QUERY_TIMINGS_RESULT_MESSAGE,
  TEST_SECRETS_MESSAGE,
  TEST_SECRETS_RESULT_MESSAGE,
} from './shared/handshake';

// The core utility process (spec 01 §2.2). The main process forks it with its paths and log level (core-args.ts).

/**
 * Fails fast if the native module can't load in the utility process, so the smoke and packaged tests catch a broken
 * native build (WP 0.1 acceptance criterion 2) before WP 1.7's store depends on it.
 */
function assertSqliteLoads(): void {
  const db = new Database(':memory:');
  db.prepare('select sqlite_version()').get();
  db.close();
}

assertSqliteLoads();

const args = parseCoreArgs(process.argv, process.env);
// The main process's log, for diagnostics (spec 01 §4.10); it sits in the same logs folder as the core's.
if (args.mainLogFile) process.env['SUITE_MAIN_LOG'] = args.mainLogFile;

// Test builds only (SUITE_TEST=1), before the core creates its egress gate (suite principles §3.3): list loopback
// connections in the ledger too (SUITE_EGRESS_LOOPBACK=listed), and record every TCP destination this process
// reaches into a file (SUITE_EGRESS_RECORD), for the e2e that compares the ledger with what the app used.
if (process.env['SUITE_TEST'] === '1') {
  const listed = process.env['SUITE_EGRESS_LOOPBACK'] === 'listed';
  if (listed) listLoopbackConnections();
  const file = process.env['SUITE_EGRESS_RECORD'];
  if (file) installRecorder({ file, loopback: listed });
  // Review design §5.1: github.com is the fake GitHub on loopback (test/fake-github), so the e2e never reaches GitHub.
  // useTestGitHub throws unless the URL is plain http on a loopback address: even a packaged build started with these
  // variables can't send a github.com token to another machine.
  const github = process.env['SUITE_TEST_GITHUB_URL'];
  if (github) useTestGitHub(github);
  // Review Phase 3 plan §3.3.3: gitlab.com is the fake GitLab (test/fake-gitlab), under the same loopback-only rule.
  const gitlab = process.env['SUITE_TEST_GITLAB_URL'];
  if (gitlab) useTestGitLab(gitlab);
}

// WP 5.21: from a Flatpak, the programs the core starts run on the host, found on the host's PATH, and the files it
// writes for them sit in a temp folder the host sees too.
const sandbox = currentSandbox();
adoptHostPath(sandbox);

const core = startCore({
  parentPort: process.parentPort,
  logLevel: args.logLevel,
  paths: {
    dataDir: args.dataDir,
    tempDir: coreTempDir({ sandbox, env: process.env, tmpdir: tmpdir(), pid: process.pid }),
    logsDir: path.join(args.dataDir, 'logs'),
    appDirs: args.appDirs,
  },
  // WP 5.18 plan §3.6: what Settings → Agents' setup snippets are built from.
  mcp: { launcher: args.mcpLauncher },
  // WP 5.2: the e2e's fake driver registry, which main passes only from a test build that isn't packaged.
  ...(args.testRegistry
    ? {
        plugins: {
          registryKeys: [
            {
              keyId: keyIdOf(args.testRegistry.publicKey) ?? '',
              publicKey: args.testRegistry.publicKey,
              status: 'active' as const,
            },
          ],
          ...(args.testRegistry.artifactOrigin === null
            ? {}
            : { artifactOrigin: args.testRegistry.artifactOrigin }),
        },
      }
    : {}),
});

// Graceful shutdown on quit (WP 1.8 item 2): close every window and connection, then exit. The main process kills
// the core if this takes more than 3 s.
process.parentPort.on('message', (event: { data: unknown }) => {
  if ((event.data as { type?: unknown } | null)?.type !== SHUTDOWN_MESSAGE) return;
  try {
    core.close();
  } finally {
    process.exit(0);
  }
});

// Test builds only (SUITE_TEST=1): round-trip a secret through the core's `main.*` client, so the E2E tests prove
// the parent-port path (WP 1.8 acceptance criterion 4).
if (process.env['SUITE_TEST'] === '1') {
  process.parentPort.on('message', (event: { data: unknown }) => {
    const data = event.data as { type?: unknown; id?: unknown; plaintext?: unknown } | null;
    if (data?.type !== TEST_SECRETS_MESSAGE || typeof data.plaintext !== 'string') return;
    const secrets = core.services.main.main.secrets;
    void (async () => {
      try {
        const { ciphertext } = await secrets.encrypt({ plaintext: data.plaintext as string });
        const { plaintext } = await secrets.decrypt({ ciphertext });
        const status = await secrets.status();
        process.parentPort.postMessage({
          type: TEST_SECRETS_RESULT_MESSAGE,
          id: data.id,
          ciphertext,
          plaintext,
          status,
        });
      } catch (error) {
        process.parentPort.postMessage({
          type: TEST_SECRETS_RESULT_MESSAGE,
          id: data.id,
          error: String(error),
        });
      }
    })();
  });
}

// Test builds only (SUITE_TEST=1): record when each statement's result opened and its first rows arrived, and hand
// them to the main process on request, for the PERF-3 benchmark (WP 3.3, 04 §6).
if (process.env['SUITE_TEST'] === '1') {
  enableQueryTimings();
  process.parentPort.on('message', (event: { data: unknown }) => {
    const data = event.data as { type?: unknown; id?: unknown } | null;
    if (data?.type !== TEST_QUERY_TIMINGS_MESSAGE) return;
    process.parentPort.postMessage({
      type: TEST_QUERY_TIMINGS_RESULT_MESSAGE,
      id: data.id,
      timings: queryTimings(),
    });
  });
}

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { expect, launchForTest, test } from '../fixtures/app';

// A failing spec leaves a trace, a video, screenshots and the app's logs (WP 2.9 acceptance criterion 2). The first
// test fails on purpose and runs only with E2E_SELFTEST_FAIL=1; the second runs it in a child Playwright and reads
// the attachments from its JSON report.

const FAILING_TITLE = 'fails on purpose, leaving its artifacts';

test(FAILING_TITLE, async ({ page }) => {
  test.skip(process.env['E2E_SELFTEST_FAIL'] !== '1', 'Fails on purpose; set E2E_SELFTEST_FAIL=1 to run it.');
  await expect(page.getByTestId('shell.root')).toBeVisible();
  expect('the app', 'This failure is deliberate (E2E_SELFTEST_FAIL=1).').toBe('a different app');
});

interface JsonReport {
  suites: JsonSuite[];
}
interface JsonSuite {
  suites?: JsonSuite[];
  specs: {
    title: string;
    tests: { results: { status: string; attachments: { name: string; path?: string }[] }[] }[];
  }[];
}

function findSpec(suites: JsonSuite[], title: string): JsonSuite['specs'][number] | undefined {
  for (const suite of suites) {
    const found = suite.specs.find((spec) => spec.title === title) ?? findSpec(suite.suites ?? [], title);
    if (found) return found;
  }
  return undefined;
}

test('a failing spec attaches the app trace, a video, screenshots and the logs', () => {
  test.setTimeout(240_000);
  test.skip(process.env['E2E_SELFTEST_FAIL'] === '1', 'This is the outer run.');
  const outputDir = mkdtempSync(path.join(tmpdir(), 'suite-e2e-artifacts-'));
  const report = path.join(outputDir, 'report.json');
  try {
    const child = spawnSync(
      process.execPath,
      [
        require.resolve('@playwright/test/cli'),
        'test',
        '--project=e2e',
        '--workers=1',
        '--retries=0',
        `--output=${path.join(outputDir, 'results')}`,
        '--reporter=json',
        '-g',
        FAILING_TITLE,
        path.relative(process.cwd(), __filename),
      ],
      {
        env: { ...process.env, E2E_SELFTEST_FAIL: '1', PLAYWRIGHT_JSON_OUTPUT_NAME: report },
        encoding: 'utf8',
        timeout: 220_000,
      },
    );
    expect(child.status, child.stderr).toBe(1);
    const spec = findSpec((JSON.parse(readFileSync(report, 'utf8')) as JsonReport).suites, FAILING_TITLE);
    const result = spec?.tests[0]?.results[0];
    expect(result?.status).toBe('failed');
    const attachments = result?.attachments ?? [];
    const names = attachments.map((attachment) => attachment.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'app trace',
        'screenshot: window 1',
        expect.stringMatching(/^video: .+\.webm$/),
        'log: main.log',
        'log: core.log',
      ]),
    );
    for (const attachment of attachments)
      if (attachment.path) expect(existsSync(attachment.path), attachment.name).toBe(true);
  } finally {
    rmSync(outputDir, { recursive: true, force: true });
  }
});

test('an app that fails to start still has its logs attached', async ({ dataDir }, testInfo) => {
  mkdirSync(path.join(dataDir, 'logs'));
  writeFileSync(path.join(dataDir, 'logs', 'main.log'), '{"msg":"Starting"}\n');
  const failingLaunch = (): Promise<never> => Promise.reject(new Error('The app did not start.'));
  await expect(launchForTest(dataDir, testInfo, failingLaunch)).rejects.toThrow('The app did not start.');
  expect(testInfo.attachments.map((attachment) => attachment.name)).toContain('log: main.log');
});

import path from 'node:path';

import { expect, test } from '@playwright/test';

// The lint rule against fixed sleeps in e2e/specs (WP 2.9 item 6), checked on probe files.

const repoRoot = path.resolve(__dirname, '../..');

async function lintSpec(code: string): Promise<string[]> {
  const { ESLint } = await import('eslint');
  const eslint = new ESLint({ cwd: repoRoot });
  const [result] = await eslint.lintText(code, {
    filePath: path.join(repoRoot, 'e2e/specs/__lint_probe__.spec.ts'),
  });
  return (result?.messages ?? []).filter((m) => m.ruleId === 'no-restricted-syntax').map((m) => m.message);
}

test('fixed sleeps in specs fail lint', async () => {
  test.setTimeout(120_000);
  const messages = await lintSpec(
    [
      "import { test } from '@playwright/test';",
      "test('sleeps', async ({ page }) => {",
      '  await page.waitForTimeout(500);',
      '  await new Promise((resolve) => setTimeout(resolve, 500));',
      '});',
      '',
    ].join('\n'),
  );
  expect(messages).toHaveLength(2);
  expect(messages[0]).toMatch(/No fixed sleeps in e2e specs \(waitForTimeout\)/);
  expect(messages[1]).toMatch(/No fixed sleeps in e2e specs \(setTimeout\)/);
});

test('waiting for a condition passes lint', async () => {
  test.setTimeout(120_000);
  const messages = await lintSpec(
    [
      "import { expect, test } from '@playwright/test';",
      "test('waits', async ({ page }) => {",
      "  await expect(page.getByTestId('shell.root')).toBeVisible();",
      '});',
      '',
    ].join('\n'),
  );
  expect(messages).toEqual([]);
});

test("Playwright's test.setTimeout and page.setDefaultTimeout are not sleeps", async () => {
  test.setTimeout(120_000);
  const messages = await lintSpec(
    [
      "import { test } from '@playwright/test';",
      "test('slow', async ({ page }) => {",
      '  test.setTimeout(180_000);',
      '  page.setDefaultTimeout(10_000);',
      '});',
      '',
    ].join('\n'),
  );
  expect(messages).toEqual([]);
});

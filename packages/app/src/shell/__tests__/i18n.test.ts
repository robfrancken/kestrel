// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

import en from '../locales/en.json';

// WP 0.4 acceptance criterion 10: no raw user-facing text in the shell's templates, and every shell string it uses
// is in shell/locales/en.json.

const src = fileURLToPath(new URL('../..', import.meta.url));
const repo = path.resolve(src, '../../..');
const SHELL_DIRS = ['shell', 'shared', 'dev'];

function files(dir: string, ext: RegExp): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : files(full, ext);
    return ext.test(entry.name) ? [full] : [];
  });
}

const shellFiles = (ext: RegExp): string[] => [
  ...SHELL_DIRS.flatMap((d) => files(path.join(src, d), ext)),
  ...(ext.test('App.vue') ? [path.join(src, 'App.vue')] : []),
];

const has = (key: string): boolean =>
  key
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined,
      en,
    ) !== undefined;

describe('shell text', () => {
  it('has no raw text in templates', async () => {
    const eslint = new ESLint({
      cwd: repo,
      // Only this rule, and no type information: building the TypeScript program is `pnpm lint`'s job, and doing it
      // here made the test time out in a busy full run.
      overrideConfig: {
        languageOptions: { parserOptions: { projectService: false, project: false, program: null } },
        rules: { '@intlify/vue-i18n/no-raw-text': 'error' },
      },
      ruleFilter: ({ ruleId }) => ruleId === '@intlify/vue-i18n/no-raw-text',
    });
    const results = await eslint.lintFiles(shellFiles(/\.vue$/));
    const raw = results.flatMap((r) =>
      r.messages
        .filter((m) => m.ruleId === '@intlify/vue-i18n/no-raw-text')
        .map((m) => `${path.relative(src, r.filePath)}:${m.line} ${m.message}`),
    );
    expect(raw).toEqual([]);
  }, 60_000);

  it('defines every shell key it uses', () => {
    const used = new Set<string>();
    for (const file of shellFiles(/\.(vue|ts)$/)) {
      for (const match of readFileSync(file, 'utf8').matchAll(
        /(?:\bt\(\s*|title: |category: )['"`](shell\.[a-zA-Z.]+)['"`]/g,
      ))
        if (match[1]) used.add(match[1]);
    }
    for (const env of ['local', 'development', 'testing', 'staging', 'production'])
      used.add(`shell.environment.${env}`);
    expect(used.size).toBeGreaterThan(20);
    expect([...used].filter((key) => !has(key))).toEqual([]);
  });
});

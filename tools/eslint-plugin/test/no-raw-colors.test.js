import { RuleTester } from 'eslint';
import vueParser from 'vue-eslint-parser';
import { describe, expect, it } from 'vitest';

import rule, { ALLOWED } from '../src/rules/no-raw-colors.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const ROOT = '/repo';
const at = (/** @type {string} */ file) => `${ROOT}/${file}`;
const TS = at('packages/app/src/features/a/thing.ts');
const VUE = at('packages/app/src/features/a/Thing.vue');
const vue = {
  parser: vueParser,
  ecmaVersion: /** @type {const} */ ('latest'),
  sourceType: /** @type {const} */ ('module'),
};

const ruleTester = new RuleTester({
  languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
  settings: { suite: { rootDir: ROOT } },
});

ruleTester.run('no-raw-colors', rule, {
  valid: [
    { code: "const c = 'text-warning';", filename: TS },
    { code: "const c = 'bg-env-production text-env-production-foreground';", filename: TS },
    { code: "const c = 'var(--background)';", filename: TS },
    { code: "const c = 'text-success dark:bg-accent/50 border-border';", filename: TS },
    { code: '// a comment with #fff and text-amber-600\nconst c = 1;', filename: TS },
    { code: '/* rgb(0 0 0) */ const c = 1;', filename: TS },
    { code: 'const pattern = /#[0-9a-f]{6}/;', filename: TS },
    { code: "const id = 'context-menu';", filename: TS },
    {
      code: '<template><div class="p-2 text-muted-foreground" /></template>',
      filename: VUE,
      languageOptions: vue,
    },
    { code: '<template><!-- #fff --><div /></template>', filename: VUE, languageOptions: vue },
    { code: "const c = '#ffffff';", filename: at('packages/ui-kit/src/themes/nord.ts') },
    { code: "const c = 'text-white bg-red-500';", filename: at('packages/ui-kit/src/ui/button/index.ts') },
    {
      code: "const swatches = ['#ef4444', '#22c55e'];",
      filename: at(
        'packages/app/src/applets/database/features/connections/components/form/IdentitySection.vue',
      ),
    },
    { code: "const c = 'text-white';", filename: '/elsewhere/outside-the-repo.ts' },
  ],
  invalid: [
    { code: "const c = 'text-amber-600';", filename: TS, errors: [{ messageId: 'paletteClass' }] },
    { code: "const c = 'flex text-green-600';", filename: TS, errors: [{ messageId: 'paletteClass' }] },
    { code: "const c = 'text-white';", filename: TS, errors: [{ messageId: 'paletteClass' }] },
    { code: "const c = 'hover:bg-black';", filename: TS, errors: [{ messageId: 'paletteClass' }] },
    { code: "const c = '#fff';", filename: TS, errors: [{ messageId: 'colorLiteral' }] },
    { code: "const c = '#336791';", filename: TS, errors: [{ messageId: 'colorLiteral' }] },
    { code: "const c = 'rgb(0 0 0)';", filename: TS, errors: [{ messageId: 'colorLiteral' }] },
    { code: "const c = 'HSL(0 0% 0%)';", filename: TS, errors: [{ messageId: 'colorLiteral' }] },
    { code: 'const c = `oklch(${l} 0 0)`;', filename: TS, errors: [{ messageId: 'colorLiteral' }] },
    { code: "const c = 'bg-[#123456]';", filename: TS, errors: [{ messageId: 'colorLiteral' }] },
    {
      code: '<template><div class="p-2 dark:bg-red-500" /></template>',
      filename: VUE,
      languageOptions: vue,
      errors: [{ messageId: 'paletteClass' }],
    },
    {
      code: '<template><div style="color: #ff0000" /></template>',
      filename: VUE,
      languageOptions: vue,
      errors: [{ messageId: 'colorLiteral' }],
    },
    {
      code: "<template><div :class=\"ok ? 'text-green-600' : ''\" /></template>",
      filename: VUE,
      languageOptions: vue,
      errors: [{ messageId: 'paletteClass' }],
    },
    {
      code: '<script setup lang="ts">\nconst c = \'text-amber-700\';\n</script>\n<template><div :class="c" /></template>',
      filename: VUE,
      languageOptions: vue,
      errors: [{ messageId: 'paletteClass' }],
    },
  ],
});

describe('the allow-list', () => {
  it('gives every entry a reason', () => {
    for (const [path, reason] of Object.entries(ALLOWED)) {
      expect(path).toMatch(/^(packages|apps)\//);
      expect(reason.length, path).toBeGreaterThan(10);
    }
  });
});

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ESLint } from 'eslint';
import { beforeAll, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const eslint = new ESLint({ cwd: root });

// The first lint loads the whole config (typescript-eslint, the plugins): about 1s alone, but well past the 5s test
// timeout when the full suite loads the machine. Pay that here, under a hook timeout sized for it.
beforeAll(async () => {
  await eslint.lintText('', { filePath: path.join(root, 'packages/rpc/src/__lint_probe__.ts') });
}, 60_000);

/**
 * Lints `code` as if it lived at `file` and returns the boundary-rule messages.
 * Probe files are virtual; eslint.config.js lints them without type information.
 * @param {string} file
 * @param {string} code
 */
async function boundaryMessages(file, code) {
  const [result] = await eslint.lintText(code, { filePath: path.join(root, file) });
  return (result?.messages ?? []).filter((message) => message.ruleId === 'suite/boundaries');
}

describe('eslint.config.js enforces the boundaries rule', () => {
  it.each([
    ['packages/contracts/src/__lint_probe__.ts', "import { ref } from 'vue';\nexport const x = ref;\n"],
    [
      'packages/app/src/features/a/__lint_probe__.ts',
      "import { x } from '../b/store';\nexport const y = x;\n",
    ],
    ['packages/grid/src/__lint_probe__.ts', "import { x } from '@suite/core';\nexport const y = x;\n"],
    [
      'packages/app/src/__lint_probe__.ts',
      "import { B } from '@suite/ui-kit/ui/button';\nexport const y = B;\n",
    ],
  ])('reports a violation in %s', async (file, code) => {
    expect(await boundaryMessages(file, code)).toHaveLength(1);
  });

  it('accepts an allowed import', async () => {
    const code = "import { x } from '@suite/contracts';\nexport const y = x;\n";
    expect(await boundaryMessages('packages/rpc/src/__lint_probe__.ts', code)).toEqual([]);
  });
});

describe('eslint.config.js bans raw colours in shipped code (theming design §6)', () => {
  /** @param {string} file */
  const colourMessages = async (file) => {
    const [result] = await eslint.lintText("export const c = '#ffffff';\n", {
      filePath: path.join(root, file),
    });
    return (result?.messages ?? []).filter((message) => message.ruleId === 'suite/no-raw-colors');
  };

  it.each([
    'packages/app/src/__lint_probe__.ts',
    'packages/core/src/__lint_probe__.ts',
    'apps/desktop/src/main/__lint_probe__.ts',
    // Packages with their own eslint.config.js restate the rule.
    'packages/ui-kit/src/common/__lint_probe__.ts',
    'packages/grid/src/__lint_probe__.ts',
    'packages/sql-editor/src/__lint_probe__.ts',
  ])('reports in %s', async (file) => {
    expect(await colourMessages(file)).toHaveLength(1);
  });

  it.each([
    'packages/app/src/features/a/__tests__/__lint_probe__.ts',
    'packages/app/src/__lint_probe__.test.ts',
    'packages/app/test/__lint_probe__.ts',
    'packages/ui-kit/src/themes/__lint_probe__.ts',
    'packages/grid/src/__tests__/__lint_probe__.ts',
  ])('leaves %s alone', async (file) => {
    expect(await colourMessages(file)).toEqual([]);
  });
});

describe('eslint.config.js enforces suite/no-deep-relative in packages/* and apps/desktop', () => {
  /**
   * @param {string} file
   * @param {string} code
   */
  const deepMessages = async (file, code) => {
    const [result] = await eslint.lintText(code, { filePath: path.join(root, file) });
    return (result?.messages ?? []).filter((message) => message.ruleId === 'suite/no-deep-relative');
  };

  it.each([
    [
      'packages/app/src/applets/database/__lint_probe__.ts',
      "import { x } from '../../shell/types';\nexport const y = x;\n",
    ],
    [
      'packages/app/src/applets/database/__lint_probe__.vue',
      '<script setup lang="ts">\nimport { x } from \'../../shell/types\';\nconst y = x;\n</script>\n',
    ],
    // Packages with their own eslint.config.js get it from the root config.
    [
      'packages/ui-kit/src/common/button/__lint_probe__.ts',
      "import { cn } from '../../lib/utils';\nexport const y = cn;\n",
    ],
    [
      'apps/desktop/src/main/menu/__lint_probe__.ts',
      "import { x } from '../../shared/x';\nexport const y = x;\n",
    ],
  ])('reports in %s', async (file, code) => {
    expect(await deepMessages(file, code)).toHaveLength(1);
  });

  it.each([
    ['e2e/specs/a/__lint_probe__.ts', "import { x } from '../../fixtures/app';\nexport const y = x;\n"],
    // Node runs .mjs files without a bundler, and it adds no extensions to subpath-import targets.
    [
      'packages/ui-kit/scripts/a/__lint_probe__.mjs',
      "import { x } from '../../src/lib/utils.js';\nexport const y = x;\n",
    ],
  ])('leaves %s alone', async (file, code) => {
    expect(await deepMessages(file, code)).toEqual([]);
  });
});

describe('eslint.config.js bans raw networking outside @suite/egress (suite principles §3.3)', () => {
  /** @param {string} file */
  const networkMessages = async (file) => {
    const [result] = await eslint.lintText("import net from 'node:net';\nexport const s = net;\n", {
      filePath: path.join(root, file),
    });
    return (result?.messages ?? []).filter((message) => message.ruleId === 'suite/no-raw-network');
  };

  it.each([
    'packages/core/src/__lint_probe__.ts',
    'packages/ssh/src/__lint_probe__.ts',
    'apps/desktop/src/main/__lint_probe__.ts',
    'apps/desktop/src/renderer/__lint_probe__.ts',
    'packages/app/src/__lint_probe__.ts',
    // Packages with their own eslint.config.js restate the rule.
    'packages/ui-kit/src/common/__lint_probe__.ts',
    'packages/grid/src/__lint_probe__.ts',
    'packages/sql-editor/src/__lint_probe__.ts',
  ])('reports in %s', async (file) => {
    expect(await networkMessages(file)).toHaveLength(1);
  });

  it.each([
    'packages/egress/src/__lint_probe__.ts',
    'packages/driver-api/src/conformance/__lint_probe__.ts',
    'packages/core/src/runtime/__tests__/__lint_probe__.ts',
    'packages/core/src/__lint_probe__.test.ts',
    'packages/app/test/__lint_probe__.ts',
    'apps/desktop/test/__lint_probe__.ts',
    'apps/desktop/src/__lint_probe__.e2e.ts',
    'packages/grid/src/__tests__/__lint_probe__.ts',
    'test/egress/__lint_probe__.ts',
    'test/env/__lint_probe__.ts',
  ])('leaves %s alone', async (file) => {
    expect(await networkMessages(file)).toEqual([]);
  });
});

describe('eslint.config.js enforces the security rules', () => {
  /**
   * @param {string} file
   * @param {string} code
   */
  const ruleIds = async (file, code) => {
    const [result] = await eslint.lintText(code, { filePath: path.join(root, file) });
    return (result?.messages ?? []).map((message) => message.ruleId);
  };

  it.each([
    'packages/core/src/__lint_probe__.ts',
    'apps/desktop/src/main/__lint_probe__.ts',
    // Packages with their own eslint.config.js get it from the root config.
    'packages/grid/src/__lint_probe__.ts',
    'scripts/__lint_probe__.mjs',
  ])('reports eslint-plugin-security and suite/no-shell-string in %s', async (file) => {
    const code =
      "import { exec } from 'node:child_process';\nexport const run = (dir: string, code: string) => {\n" +
      '  exec(`ls ${dir}`);\n  return eval(code);\n};\n';
    const ids = await ruleIds(file, file.endsWith('.mjs') ? code.replace(/: string/g, '') : code);
    expect(ids).toEqual(
      expect.arrayContaining(['suite/no-shell-string', 'security/detect-eval-with-expression']),
    );
  });

  it('reports shell.openExternal outside the allow-list helper', async () => {
    const code =
      "import { shell } from 'electron';\nexport const open = (url: string) => shell.openExternal(url);\n";
    expect(await ruleIds('apps/desktop/src/main/__lint_probe__.ts', code)).toContain(
      'suite/no-raw-open-external',
    );
  });

  it.each(['packages/app/src/__lint_probe__.vue', 'packages/ui-kit/src/common/__lint_probe__.vue'])(
    'reports v-html in %s',
    async (file) => {
      const code =
        '<script setup lang="ts">\nconst html = \'<b>x</b>\';\n</script>\n<template><div v-html="html" /></template>\n';
      expect(await ruleIds(file, code)).toContain('vue/no-v-html');
    },
  );

  // Messages, translations and data render as text (WP 5.22 §4), so no other way into HTML is open either.
  it.each([
    [
      'packages/app/src/__lint_probe__.vue',
      '<script setup lang="ts">\nconst text = \'x\';\n</script>\n<template><div :innerHTML="text" /></template>\n',
      'vue/no-restricted-v-bind',
    ],
    [
      'packages/ui-kit/src/common/__lint_probe__.vue',
      '<script setup lang="ts">\nconst text = \'x\';\n</script>\n<template><iframe v-bind:srcdoc="text" /></template>\n',
      'vue/no-restricted-v-bind',
    ],
    [
      'packages/app/src/features/a/__lint_probe__.vue',
      '<script setup lang="ts">\nconst text = \'x\';\n</script>\n<template><div :inner-h-t-m-l.prop="text" /></template>\n',
      'vue/no-restricted-v-bind',
    ],
    [
      'packages/app/src/__lint_probe__.ts',
      'export const show = (el: HTMLElement, text: string) => {\n  el.innerHTML = text;\n};\n',
      'no-restricted-properties',
    ],
    [
      'packages/grid/src/__lint_probe__.ts',
      "export const show = (el: HTMLElement, text: string) => el.insertAdjacentHTML('beforeend', text);\n",
      'no-restricted-properties',
    ],
    [
      'apps/desktop/src/renderer/__lint_probe__.ts',
      'export const show = (text: string) => document.write(text);\n',
      'no-restricted-properties',
    ],
    [
      'packages/sql-editor/src/__lint_probe__.ts',
      "import { h } from 'vue';\nexport const node = (text: string) => h('div', { innerHTML: text });\n",
      'no-restricted-syntax',
    ],
  ])('reports a way into HTML in %s', async (file, code, rule) => {
    expect(await ruleIds(file, code)).toContain(rule);
  });

  it.each([
    'packages/app/src/features/a/__tests__/__lint_probe__.ts',
    'packages/sql-editor/src/__lint_probe__.test.ts',
    'packages/app/test/browser/__lint_probe__.ts',
  ])('lets tests reset the DOM with innerHTML in %s', async (file) => {
    const ids = await ruleIds(file, "document.body.innerHTML = '';\nexport {};\n");
    expect(ids).not.toContain('no-restricted-properties');
  });
});

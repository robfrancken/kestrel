import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

import rule, { ALLOWED_PATHS } from '../src/rules/no-raw-open-external.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const ROOT = '/repo';
const at = (/** @type {string} */ file) => `${ROOT}/${file}`;
const TS = at('apps/desktop/src/main/thing.ts');

const ruleTester = new RuleTester({
  languageOptions: { parser: tseslint.parser, ecmaVersion: 'latest', sourceType: 'module' },
  settings: { suite: { rootDir: ROOT } },
});

ruleTester.run('no-raw-open-external', rule, {
  valid: [
    { code: "import { openExternalUrl } from './open-external';\nvoid openExternalUrl(url);", filename: TS },
    { code: "import { shell } from 'electron';\nshell.showItemInFolder(path);", filename: TS },
    { code: "import type { Shell } from 'electron';\nlet s: Shell;", filename: TS },
    // The renderer's platform API, not Electron's shell.
    { code: 'api.shell.openExternal(url);', filename: at('packages/app/src/platform/index.ts') },
    { code: 'deps.openExternal(url);', filename: TS },
    {
      code: "import { shell } from 'electron';\nawait shell.openExternal(url);",
      filename: at('apps/desktop/src/main/open-external.ts'),
    },
  ],
  invalid: [
    {
      code: "import { shell } from 'electron';\nawait shell.openExternal(url);",
      filename: TS,
      errors: [{ messageId: 'raw' }],
    },
    {
      code: "import { shell as s } from 'electron';\nvoid s['openExternal'](url);",
      filename: TS,
      errors: [{ messageId: 'raw' }],
    },
    {
      code: "import { shell } from 'electron';\nconst open = shell.openExternal;",
      filename: TS,
      errors: [{ messageId: 'raw' }],
    },
    {
      code: "import { shell } from 'electron';\nconst { openExternal } = shell;",
      filename: TS,
      errors: [{ messageId: 'raw' }],
    },
    {
      code: "import * as electron from 'electron';\nelectron.shell.openExternal(url);",
      filename: TS,
      errors: [{ messageId: 'raw' }],
    },
    {
      code: "import electron from 'electron';\nelectron.shell.openExternal(url);",
      filename: at('apps/desktop/src/main/updater/index.ts'),
      errors: [{ messageId: 'raw' }],
    },
  ],
});

describe('ALLOWED_PATHS', () => {
  it('gives a reason for every entry', () => {
    for (const reason of Object.values(ALLOWED_PATHS)) expect(reason.trim()).not.toBe('');
  });
});

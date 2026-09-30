import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, it } from 'vitest';

import rule from '../src/rules/boundaries.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const ROOT = '/repo';
const at = (/** @type {string} */ file) => `${ROOT}/${file}`;

const ruleTester = new RuleTester({
  languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
  settings: { freetable: { rootDir: ROOT } },
});

ruleTester.run('boundaries', rule, {
  valid: [
    { code: "import { z } from 'zod';", filename: at('packages/contracts/src/schema.ts') },
    { code: "import { x } from '@freetable/contracts';", filename: at('packages/rpc/src/client.ts') },
    {
      code: "import { x } from '@freetable/sql-tools';",
      filename: at('packages/driver-sqlite/src/checks.ts'),
    },
    { code: "import { x } from '@freetable/mock-core';", filename: at('packages/app/src/services/core.ts') },
    {
      code: "import { x } from '@freetable/mock-core/testing';",
      filename: at('packages/grid/test/grid.test.ts'),
    },
    {
      code: "import { x } from '@freetable/test-env';",
      filename: at('packages/driver-postgres/test/conformance.test.ts'),
    },
    { code: "import { readFileSync } from 'node:fs';", filename: at('packages/rpc/test/port.test.ts') },
    { code: "import { readFileSync } from 'node:fs';", filename: at('packages/core/src/store/db.ts') },
    { code: "import { app } from 'electron';", filename: at('apps/desktop/src/main/index.ts') },
    { code: "import { x } from '@freetable/core';", filename: at('apps/desktop/src/core-entry.ts') },
    {
      code: "import { Button } from '../../ui/button';",
      filename: at('packages/ui-kit/src/common/button/CommonButton.ts'),
    },
    {
      code: "import { helper } from './helper';",
      filename: at('packages/app/src/features/connections/feature.ts'),
    },
    {
      code: "import { grid } from '../../shared/grid';",
      filename: at('packages/app/src/features/query/results.ts'),
    },
    { code: "import { x } from '@freetable/core';", filename: at('scripts/tool.ts') },
    { code: "const m = import('@freetable/contracts');", filename: at('packages/app/src/main.ts') },
    {
      code: "import type { X } from '@freetable/contracts';",
      filename: at('packages/grid/src/types.ts'),
      languageOptions: { parser: tseslint.parser },
    },
    {
      code: "import { Button } from '@freetable/ui-kit/ui/button';",
      filename: at('packages/ui-kit/src/common/button/CommonButton.ts'),
    },
    {
      code: "import { Button } from '../src/ui/button';",
      filename: at('packages/ui-kit/test/button.test.ts'),
    },
    {
      code: "import { x } from '@freetable/core';",
      filename: at('packages/core/src/store/db.ts'),
    },
  ],
  invalid: [
    {
      code: "import { Button } from '@freetable/ui-kit/ui/button';",
      filename: at('packages/ui-kit/src/gallery/Gallery.ts'),
      errors: [{ messageId: 'uiKitInternal' }],
    },
    {
      code: "import { ref } from 'vue';",
      filename: at('packages/contracts/src/a.ts'),
      errors: [{ messageId: 'contractsExternal' }],
    },
    {
      code: "import { x } from '@freetable/core';",
      filename: at('packages/app/src/main.ts'),
      errors: [{ messageId: 'notAllowed' }],
    },
    {
      code: "import type { X } from '@freetable/driver-postgres';",
      filename: at('packages/app/src/types.ts'),
      languageOptions: { parser: tseslint.parser },
      errors: [{ messageId: 'notAllowed' }],
    },
    {
      code: "import { x } from '@freetable/ssh';",
      filename: at('packages/grid/src/a.ts'),
      errors: [{ messageId: 'notAllowed' }],
    },
    {
      code: "import { x } from '@freetable/desktop';",
      filename: at('packages/core/src/a.ts'),
      errors: [{ messageId: 'desktopImport' }],
    },
    {
      code: "import { Button } from '@freetable/ui-kit/ui/button';",
      filename: at('packages/app/src/shell/App.ts'),
      errors: [{ messageId: 'uiKitInternal' }],
    },
    {
      code: "import { Button } from '../ui/button';",
      filename: at('packages/ui-kit/src/gallery/Gallery.ts'),
      errors: [{ messageId: 'uiKitInternal' }],
    },
    {
      code: "import { x } from '@freetable/core/src/runtime';",
      filename: at('apps/desktop/src/main/index.ts'),
      errors: [{ messageId: 'deepImport' }],
    },
    {
      code: "import { x } from '../../core/src/index';",
      filename: at('packages/driver-sqlite/src/a.ts'),
      errors: [{ messageId: 'relativeCrossPackage' }],
    },
    {
      code: "import { x } from '../query/store';",
      filename: at('packages/app/src/features/connections/feature.ts'),
      errors: [{ messageId: 'featureIsolation' }],
    },
    {
      code: "import { x } from '../features/query/feature';",
      filename: at('packages/app/src/shell/registry.ts'),
      errors: [{ messageId: 'shellImportsFeature' }],
    },
    {
      code: "import { readFileSync } from 'node:fs';",
      filename: at('packages/grid/src/a.ts'),
      errors: [{ messageId: 'nodeBuiltin' }],
    },
    {
      code: "import fs from 'fs';",
      filename: at('packages/sql-tools/src/a.ts'),
      errors: [{ messageId: 'nodeBuiltin' }],
    },
    {
      code: "import { ipcRenderer } from 'electron';",
      filename: at('packages/app/src/main.ts'),
      errors: [{ messageId: 'electronImport' }],
    },
    {
      code: "import { x } from '@freetable/test-env';",
      filename: at('packages/core/src/a.ts'),
      errors: [{ messageId: 'testOnly' }],
    },
    {
      code: "import { x } from '@freetable/contracts';",
      filename: at('packages/newthing/src/a.ts'),
      errors: [{ messageId: 'unknownPackage' }],
    },
    {
      code: "export * from '@freetable/core';",
      filename: at('packages/app/src/index.ts'),
      errors: [{ messageId: 'notAllowed' }],
    },
    {
      code: "const m = import('@freetable/core');",
      filename: at('packages/app/src/lazy.ts'),
      errors: [{ messageId: 'notAllowed' }],
    },
  ],
});

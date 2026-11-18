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
  settings: { suite: { rootDir: ROOT } },
});

ruleTester.run('boundaries', rule, {
  valid: [
    // Review of #425: suite-mcp reads its one file by name, and its tests may write fixtures.
    {
      code: "import { constants, type Stats } from 'node:fs';\nimport { lstat, open } from 'node:fs/promises';",
      filename: at('packages/mcp-server/src/files.ts'),
      languageOptions: { parser: tseslint.parser },
    },
    {
      code: "import { mkdtemp, writeFile } from 'node:fs/promises';",
      filename: at('packages/mcp-server/test/files.test.ts'),
    },
    {
      code: "import { writeFile } from 'node:fs/promises';",
      filename: at('packages/core/src/a.ts'),
    },
    // WP 5.7: the libSQL driver builds on the SQLite family entry, and the core may import the driver.
    {
      code: "import { createSqliteDialect } from '@suite/driver-sqlite/family';",
      filename: at('packages/driver-libsql/src/dialect.ts'),
    },
    {
      code: "import { libsqlDescriptor } from '@suite/driver-libsql';",
      filename: at('packages/core/src/drivers/libsql.ts'),
    },
    {
      code: "import { helper } from './helper';",
      filename: at('packages/app/src/applets/database/features/query/feature.ts'),
    },
    {
      code: "import { grid } from '../../../../shared/grid';",
      filename: at('packages/app/src/applets/database/features/query/results.ts'),
    },
    {
      code: "import { x } from '../shared';",
      filename: at('packages/core/src/applets/code/handlers/run.ts'),
    },
    {
      code: "import { CODE_METHODS } from './applets/code/methods';",
      filename: at('packages/contracts/src/methods.ts'),
    },
    {
      code: "import { run } from '../../src/applets/code/handlers/run';",
      filename: at('packages/core/test/applets/run.test.ts'),
    },
    { code: "import { brand } from '@suite/brand';", filename: at('packages/contracts/src/x.ts') },
    { code: "import { brand } from '@suite/brand';", filename: at('packages/rpc/src/client.ts') },
    { code: "import { brand } from '@suite/brand';", filename: at('packages/ui-kit/src/common/x.ts') },
    { code: "import { brand } from '@suite/brand';", filename: at('apps/desktop/src/main/index.ts') },
    { code: "import { z } from 'zod';", filename: at('packages/contracts/src/schema.ts') },
    { code: "import { x } from '@suite/contracts';", filename: at('packages/rpc/src/client.ts') },
    {
      code: "import { x } from '@suite/sql-tools';",
      filename: at('packages/driver-sqlite/src/checks.ts'),
    },
    { code: "import { x } from '@suite/mock-core';", filename: at('packages/app/src/services/core.ts') },
    {
      code: "import { x } from '@suite/mock-core/testing';",
      filename: at('packages/grid/test/grid.test.ts'),
    },
    {
      code: "import { x } from '@suite/test-env';",
      filename: at('packages/driver-postgres/test/conformance.test.ts'),
    },
    { code: "import { readFileSync } from 'node:fs';", filename: at('packages/rpc/test/port.test.ts') },
    { code: "import { readFileSync } from 'node:fs';", filename: at('packages/core/src/store/db.ts') },
    { code: "import { app } from 'electron';", filename: at('apps/desktop/src/main/index.ts') },
    { code: "import { x } from '@suite/core';", filename: at('apps/desktop/src/core-entry.ts') },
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
    { code: "import { x } from '@suite/core';", filename: at('scripts/tool.ts') },
    { code: "const m = import('@suite/contracts');", filename: at('packages/app/src/main.ts') },
    {
      code: "import type { X } from '@suite/contracts';",
      filename: at('packages/grid/src/types.ts'),
      languageOptions: { parser: tseslint.parser },
    },
    {
      code: "import { Button } from '@suite/ui-kit/ui/button';",
      filename: at('packages/ui-kit/src/common/button/CommonButton.ts'),
    },
    {
      code: "import { Button } from '../src/ui/button';",
      filename: at('packages/ui-kit/test/button.test.ts'),
    },
    {
      code: "import { x } from '@suite/core';",
      filename: at('packages/core/src/store/db.ts'),
    },
    // Theming T2: the ui-kit's themes read the token lists from contracts; core and mock-core use the themes entry.
    { code: "import { x } from '@suite/contracts';", filename: at('packages/ui-kit/src/themes/a.ts') },
    {
      code: "import { validateTheme } from '@suite/ui-kit/themes';",
      filename: at('packages/core/src/themes/a.ts'),
    },
    {
      code: "import { validateTheme } from '@suite/ui-kit/themes';",
      filename: at('packages/mock-core/src/handlers/themes.ts'),
    },
    // A package's own #<name>/ prefix (subpath imports) is checked like the relative import it replaces.
    {
      code: "import { Command } from '#app/shell/types';",
      filename: at('packages/app/src/applets/database/features/query/feature.ts'),
    },
    {
      code: "import { grid } from '#app/applets/database/features/query/grid';",
      filename: at('packages/app/src/applets/database/features/query/results/Results.ts'),
    },
    {
      code: "import { run } from '#core/applets/code/handlers/run';",
      filename: at('packages/core/test/applets/run.test.ts'),
    },
    {
      code: "import { CODE_METHODS } from '#contracts/applets/code/methods';",
      filename: at('packages/contracts/src/methods.ts'),
    },
    {
      code: "import { Button } from '#ui-kit/ui/button';",
      filename: at('packages/ui-kit/src/common/button/CommonButton.ts'),
    },
    {
      code: "import { lazyModule } from '#desktop/shared/lazy-module';",
      filename: at('apps/desktop/src/main/index.ts'),
    },
  ],
  invalid: [
    // Review of #425: suite-mcp never starts a process and never writes a file.
    ...['child_process', 'node:child_process'].map((source) => ({
      code: `import { spawn } from '${source}';`,
      filename: at('packages/mcp-server/src/a.ts'),
      errors: [{ messageId: 'bannedBuiltin' }],
    })),
    {
      code: "const m = import('node:child_process');",
      filename: at('packages/mcp-server/src/a.ts'),
      errors: [{ messageId: 'bannedBuiltin' }],
    },
    {
      code: "import { readFile, writeFile, rm } from 'node:fs/promises';",
      filename: at('packages/mcp-server/src/a.ts'),
      errors: [
        {
          messageId: 'bannedBuiltinApi',
          data: { from: 'mcp-server', name: 'writeFile', source: 'node:fs/promises' },
        },
        {
          messageId: 'bannedBuiltinApi',
          data: { from: 'mcp-server', name: 'rm', source: 'node:fs/promises' },
        },
      ],
    },
    {
      code: "import { promises, renameSync } from 'fs';",
      filename: at('packages/mcp-server/src/a.ts'),
      errors: [{ messageId: 'bannedBuiltinApi' }, { messageId: 'bannedBuiltinApi' }],
    },
    {
      code: "export { createWriteStream } from 'node:fs';",
      filename: at('packages/mcp-server/src/a.ts'),
      errors: [{ messageId: 'bannedBuiltinApi' }],
    },
    ...[
      "import * as fs from 'node:fs';",
      "import fs from 'node:fs/promises';",
      "export * from 'node:fs';",
      "const fs = import('node:fs');",
    ].map((code) => ({
      code,
      filename: at('packages/mcp-server/src/a.ts'),
      errors: [{ messageId: 'wholeBuiltin' }],
    })),
    // WP 5.7: the SQLite driver itself, or any other entry of it, stays out of the libSQL driver's reach.
    {
      code: "import { sqliteDescriptor } from '@suite/driver-sqlite';",
      filename: at('packages/driver-libsql/src/descriptor.ts'),
      errors: [{ messageId: 'sqliteFamilyOnly' }],
    },
    {
      code: "import { x } from '@suite/driver-sqlite/other';",
      filename: at('packages/driver-libsql/src/x.ts'),
      errors: [{ messageId: 'sqliteFamilyOnly' }],
    },
    // Other drivers don't get the family entry: drivers don't import each other.
    {
      code: "import { createSqliteDialect } from '@suite/driver-sqlite/family';",
      filename: at('packages/driver-postgres/src/x.ts'),
      errors: [{ messageId: 'notAllowed' }],
    },
    {
      code: "import { x } from '../../code/features/run/feature';",
      filename: at('packages/app/src/applets/database/features/query.ts'),
      errors: [{ messageId: 'appletIsolation' }],
    },
    {
      code: "import { x } from '../../deploy/handlers/servers';",
      filename: at('packages/core/src/applets/code/handlers/run.ts'),
      errors: [{ messageId: 'appletIsolation' }],
    },
    {
      code: "import { x } from '../deploy/methods';",
      filename: at('packages/contracts/src/applets/code/methods.ts'),
      errors: [{ messageId: 'appletIsolation' }],
    },
    {
      code: "import { x } from '../../deploy/handlers/servers';",
      filename: at('packages/mock-core/src/applets/code/handlers/run.ts'),
      errors: [{ messageId: 'appletIsolation' }],
    },
    {
      code: "import { x } from '../../applets/database/features/query/feature';",
      filename: at('packages/app/src/features/settings/feature.ts'),
      errors: [{ messageId: 'importsApplet' }],
    },
    {
      code: "import { x } from '../applets/database/applet';",
      filename: at('packages/app/src/shell/registry.ts'),
      errors: [{ messageId: 'importsApplet' }],
    },
    {
      code: "import { x } from '../applets/code/handlers/run';",
      filename: at('packages/core/src/server/handlers.ts'),
      errors: [{ messageId: 'importsApplet' }],
    },
    {
      code: "import { x } from '../explorer/feature';",
      filename: at('packages/app/src/applets/database/features/query/feature.ts'),
      errors: [{ messageId: 'featureIsolation' }],
    },
    {
      code: "import { x } from '@suite/contracts';",
      filename: at('packages/brand/src/index.ts'),
      errors: [{ messageId: 'notAllowed' }],
    },
    {
      code: "import { brand } from '@suite/brand/src/index';",
      filename: at('packages/core/src/start.ts'),
      errors: [{ messageId: 'deepImport' }],
    },
    {
      code: "import { Button } from '@suite/ui-kit/ui/button';",
      filename: at('packages/ui-kit/src/gallery/Gallery.ts'),
      errors: [{ messageId: 'uiKitInternal' }],
    },
    {
      code: "import { ref } from 'vue';",
      filename: at('packages/contracts/src/a.ts'),
      errors: [{ messageId: 'contractsExternal' }],
    },
    {
      code: "import { x } from '@suite/core';",
      filename: at('packages/app/src/main.ts'),
      errors: [{ messageId: 'notAllowed' }],
    },
    {
      code: "import type { X } from '@suite/driver-postgres';",
      filename: at('packages/app/src/types.ts'),
      languageOptions: { parser: tseslint.parser },
      errors: [{ messageId: 'notAllowed' }],
    },
    {
      code: "import { x } from '@suite/ssh';",
      filename: at('packages/grid/src/a.ts'),
      errors: [{ messageId: 'notAllowed' }],
    },
    {
      code: "import { x } from '@suite/desktop';",
      filename: at('packages/core/src/a.ts'),
      errors: [{ messageId: 'desktopImport' }],
    },
    {
      code: "import { Button } from '@suite/ui-kit/ui/button';",
      filename: at('packages/app/src/shell/App.ts'),
      errors: [{ messageId: 'uiKitInternal' }],
    },
    {
      code: "import { Button } from '../ui/button';",
      filename: at('packages/ui-kit/src/gallery/Gallery.ts'),
      errors: [{ messageId: 'uiKitInternal' }],
    },
    {
      code: "import { x } from '@suite/core/src/runtime';",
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
      code: "import { x } from '@suite/test-env';",
      filename: at('packages/core/src/a.ts'),
      errors: [{ messageId: 'testOnly' }],
    },
    {
      code: "import { x } from '@suite/contracts';",
      filename: at('packages/newthing/src/a.ts'),
      errors: [{ messageId: 'unknownPackage' }],
    },
    {
      code: "export * from '@suite/core';",
      filename: at('packages/app/src/index.ts'),
      errors: [{ messageId: 'notAllowed' }],
    },
    {
      code: "const m = import('@suite/core');",
      filename: at('packages/app/src/lazy.ts'),
      errors: [{ messageId: 'notAllowed' }],
    },
    {
      code: "import { CommonButton } from '@suite/ui-kit';",
      filename: at('packages/core/src/x.ts'),
      errors: [{ messageId: 'uiKitThemesOnly' }],
    },
    {
      code: "import { gallery } from '@suite/ui-kit/gallery';",
      filename: at('packages/mock-core/src/handlers/themes.ts'),
      errors: [{ messageId: 'uiKitThemesOnly' }],
    },
    // The same checks through the #<name>/ prefix: an alias can't get round any of them.
    {
      code: "import { x } from '#app/applets/code/features/run/feature';",
      filename: at('packages/app/src/applets/database/features/query.ts'),
      errors: [{ messageId: 'appletIsolation' }],
    },
    {
      code: "import { x } from '#core/applets/deploy/handlers/servers';",
      filename: at('packages/core/src/applets/code/handlers/run.ts'),
      errors: [{ messageId: 'appletIsolation' }],
    },
    {
      code: "import { x } from '#app/applets/database/applet';",
      filename: at('packages/app/src/shell/registry.ts'),
      errors: [{ messageId: 'importsApplet' }],
    },
    {
      code: "import { x } from '#core/applets/code/handlers/run';",
      filename: at('packages/core/src/server/handlers.ts'),
      errors: [{ messageId: 'importsApplet' }],
    },
    {
      code: "import { x } from '#app/applets/database/features/explorer/feature';",
      filename: at('packages/app/src/applets/database/features/query/feature.ts'),
      errors: [{ messageId: 'featureIsolation' }],
    },
    {
      code: "import { x } from '#app/features/query/store';",
      filename: at('packages/app/src/features/connections/feature.ts'),
      errors: [{ messageId: 'featureIsolation' }],
    },
    {
      code: "export { x } from '#app/features/../features/query/store';",
      filename: at('packages/app/src/features/connections/feature.ts'),
      errors: [{ messageId: 'featureIsolation' }],
    },
    {
      code: "const m = import('#app/features/query/feature');",
      filename: at('packages/app/src/shell/registry.ts'),
      errors: [{ messageId: 'shellImportsFeature' }],
    },
    {
      code: "import { Button } from '#ui-kit/ui/button';",
      filename: at('packages/ui-kit/src/gallery/Gallery.ts'),
      errors: [{ messageId: 'uiKitInternal' }],
    },
    {
      code: "import { x } from '#app/../../core/src/index';",
      filename: at('packages/app/src/main.ts'),
      errors: [{ messageId: 'relativeCrossPackage' }],
    },
    // Each package uses only its own prefix; other packages are imported by name.
    {
      code: "import { x } from '#core/server/rpc';",
      filename: at('packages/app/src/main.ts'),
      errors: [{ messageId: 'foreignAlias', data: { source: '#core/server/rpc', own: 'app' } }],
    },
    {
      code: "import { Button } from '#ui-kit/ui/button';",
      filename: at('packages/app/src/shell/App.ts'),
      errors: [{ messageId: 'foreignAlias' }],
    },
    {
      code: "import { x } from '#app/shell/types';",
      filename: at('apps/desktop/src/main/index.ts'),
      errors: [{ messageId: 'foreignAlias' }],
    },
  ],
});

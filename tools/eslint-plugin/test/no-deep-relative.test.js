import { fileURLToPath } from 'node:url';

import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import vueParser from 'vue-eslint-parser';
import { describe, it } from 'vitest';

import rule from '../src/rules/no-deep-relative.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

// A repository whose packages/app and apps/desktop declare their prefix and whose packages/grid doesn't.
const ROOT = fileURLToPath(new URL('fixtures/aliases', import.meta.url));
const at = (/** @type {string} */ file) => `${ROOT}/${file}`;
const tree = at('packages/app/src/applets/database/features/explorer/components/Tree.ts');

const ruleTester = new RuleTester({
  languageOptions: { ecmaVersion: 'latest', sourceType: 'module', parser: tseslint.parser },
  settings: { suite: { rootDir: ROOT } },
});

ruleTester.run('no-deep-relative', rule, {
  valid: [
    { code: "import { x } from './helper';", filename: tree },
    { code: "import { x } from '../feature';", filename: tree },
    { code: "import { x } from '#app/shell/types';", filename: tree },
    { code: "import { x } from '@suite/contracts';", filename: tree },
    // Outside the package's src/: its manifest, its dev fixtures, another package (suite/boundaries reports that).
    { code: "import pkg from '../../../../../../package.json';", filename: tree },
    {
      code: "import { x } from '../../dev/fixture';",
      filename: at('packages/app/test/browser/flow.spec.ts'),
    },
    { code: "import { x } from '../../../../../../../core/src/index';", filename: tree },
    // Outside packages/ and apps/desktop.
    { code: "import { x } from '../../fixtures/app';", filename: at('e2e/specs/a/b.spec.ts') },
    { code: "jest.mock('../../../../../shell/types');", filename: tree },
    { code: 'const m = import(name);', filename: tree },
  ],
  invalid: [
    {
      code: "import type { Command } from '../../../../../shell/types';",
      filename: tree,
      output: "import type { Command } from '#app/shell/types';",
      errors: [
        {
          messageId: 'deepRelative',
          data: { source: '../../../../../shell/types', alias: '#app/shell/types' },
        },
      ],
    },
    {
      code: 'import { panel } from "../../query/panel";',
      filename: tree,
      output: 'import { panel } from "#app/applets/database/features/query/panel";',
      errors: [{ messageId: 'deepRelative' }],
    },
    {
      code: "export * from '../../query/panel';\nexport { a } from '../../query/a.js';",
      filename: tree,
      output:
        "export * from '#app/applets/database/features/query/panel';\nexport { a } from '#app/applets/database/features/query/a.js';",
      errors: [{ messageId: 'deepRelative' }, { messageId: 'deepRelative' }],
    },
    {
      code: "const Panel = () => import('../../../../../shell/__tests__/fixtures/Panel.vue');",
      filename: tree,
      output: "const Panel = () => import('#app/shell/__tests__/fixtures/Panel.vue');",
      errors: [{ messageId: 'deepRelative' }],
    },
    {
      code: [
        "vi.mock('../../../../../services/core');",
        "vi.doMock('../../../../../services/core');",
        "const actual = await vi.importActual<typeof import('../../../../../services/core')>('../../../../../services/core');",
      ].join('\n'),
      filename: tree,
      output: [
        "vi.mock('#app/services/core');",
        "vi.doMock('#app/services/core');",
        "const actual = await vi.importActual<typeof import('#app/services/core')>('#app/services/core');",
      ].join('\n'),
      errors: Array.from({ length: 4 }, () => ({ messageId: 'deepRelative' })),
    },
    {
      code: "import { run } from '../../src/applets/code/run';",
      filename: at('packages/app/test/applets/run.test.ts'),
      output: "import { run } from '#app/applets/code/run';",
      errors: [{ messageId: 'deepRelative' }],
    },
    {
      code: "import { lazyModule } from '../../shared/lazy-module';",
      filename: at('apps/desktop/src/main/menu/build.ts'),
      output: "import { lazyModule } from '#desktop/shared/lazy-module';",
      errors: [{ messageId: 'deepRelative' }],
    },
    {
      code: '<script setup lang="ts">\nimport Tree from \'../../../../../shell/Tree.vue\';\n</script>\n',
      filename: at('packages/app/src/applets/database/features/explorer/components/Tree.vue'),
      languageOptions: { parser: vueParser, parserOptions: { parser: tseslint.parser } },
      output: '<script setup lang="ts">\nimport Tree from \'#app/shell/Tree.vue\';\n</script>\n',
      errors: [{ messageId: 'deepRelative' }],
    },
    {
      // No #grid/* yet: say what to add instead of rewriting to an import that wouldn't resolve.
      code: "import { x } from '../../model/rows';",
      filename: at('packages/grid/src/render/cells/Cell.ts'),
      output: null,
      errors: [
        {
          messageId: 'undeclaredPrefix',
          data: { source: '../../model/rows', name: 'grid', dir: 'packages/grid', alias: '#grid/model/rows' },
        },
      ],
    },
  ],
});

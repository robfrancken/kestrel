// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { aliasImports, collidingExports, forbiddenImports, missingWrappers } from '../check.mjs';
import { relativize } from '../relativize.mjs';
import { generate } from '../wrap.mjs';
import { createFixture } from './fixture.mjs';

/** @type {string[]} */
const dirs = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('missingWrappers', () => {
  it('passes once every part and helper is wrapped, and names what is missing', async () => {
    const root = createFixture();
    dirs.push(root);
    expect(missingWrappers(root)).toHaveLength(7); // 3 parts + 4 helpers, nothing generated yet
    await generate({ root });
    expect(missingWrappers(root)).toEqual([]);
    rmSync(path.join(root, 'src/common/widget/CommonWidget.vue'));
    expect(missingWrappers(root)).toEqual([
      expect.stringContaining('part Widget has no wrapper CommonWidget'),
    ]);
  });
});

describe('collidingExports', () => {
  it('passes on the fixture, and names both families when two export the same prefixed name', () => {
    const root = createFixture();
    dirs.push(root);
    expect(collidingExports(root)).toEqual([]);
    // A second family that re-exports the same part and the same helper: both land in src/common/index.ts.
    const gadget = path.join(root, 'src/ui/gadget');
    mkdirSync(gadget, { recursive: true });
    writeFileSync(path.join(gadget, 'Widget.vue'), '<template><div /></template>\n');
    writeFileSync(
      path.join(gadget, 'index.ts'),
      [
        "export { default as Widget } from './Widget.vue';",
        "export const widgetVariants = () => 'x';",
        '',
      ].join('\n'),
    );
    expect(collidingExports(root)).toEqual([
      expect.stringContaining('gadget and widget both export CommonWidget'),
      expect.stringContaining('gadget and widget both export commonWidgetVariants'),
    ]);
  });
});

describe('aliasImports', () => {
  /** @param {Record<string, string>} files contents by path under src/ */
  function uiKitWith(files) {
    const root = mkdtempSync(path.join(os.tmpdir(), 'ui-check-alias-'));
    dirs.push(root);
    for (const [name, code] of Object.entries(files)) {
      const file = path.join(root, 'src', name);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, code);
    }
    return root;
  }

  it('reports a "@/" import the shadcn-vue CLI left behind, in an SFC and in a .ts', () => {
    const root = uiKitWith({
      'ui/sheet/SheetContent.vue': [
        '<script setup lang="ts">',
        "import { Button } from '@/ui/button';",
        '</script>',
        '',
        '<template><div /></template>',
        '',
      ].join('\n'),
      'lib/other.ts': "import { cn } from '@/lib/utils';",
    });
    const problems = aliasImports(root);
    expect(problems).toHaveLength(2);
    expect(problems).toEqual(
      expect.arrayContaining([
        expect.stringContaining('src/ui/sheet/SheetContent.vue: imports "@/ui/button"'),
        expect.stringContaining('src/lib/other.ts: imports "@/lib/utils"'),
      ]),
    );
    for (const problem of problems) expect(problem).toContain('pnpm ui:add');
  });

  it('passes on relative and bare-package imports, and on "@/" text inside a string', () => {
    const root = uiKitWith({
      'common/button/CommonButton.ts': [
        "import { h } from 'vue';",
        "import Inner from '../../ui/button/Button.vue';",
        "import { cn } from '../../lib/utils';",
        'export const hint = "import { Button } from \'@/ui/button\'";',
        'export default { h, Inner, cn };',
      ].join('\n'),
      'gallery/Demo.vue': [
        '<script setup lang="ts">',
        "import { CommonButton } from '../common/button';",
        '</script>',
        '',
        '<template><CommonButton /></template>',
        '',
      ].join('\n'),
    });
    expect(aliasImports(root)).toEqual([]);
  });
});

describe('forbiddenImports', () => {
  /**
   * @param {string} file repository-relative
   * @param {string} code
   */
  function repoWith(file, code) {
    const repo = mkdtempSync(path.join(os.tmpdir(), 'ui-check-repo-'));
    dirs.push(repo);
    mkdirSync(path.join(repo, 'packages/ui-kit/src/ui/button'), { recursive: true });
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), code);
    return repo;
  }

  it.each([
    ['packages/app/src/view.ts', "import { Button } from '@suite/ui-kit/ui/button';"],
    [
      'packages/ui-kit/src/gallery/Demo.vue',
      '<script setup lang="ts">\nimport { Button } from \'../ui/button\';\n</script>',
    ],
    ['packages/ui-kit/test/x.test.ts', "const m = await import('../src/ui/button');"],
    ['packages/ui-kit/src/gallery/demos/Demo.ts', "import { Button } from '#ui-kit/ui/button';"],
  ])('reports %s', (file, code) => {
    const repo = repoWith(file, code);
    expect(forbiddenImports(repo, path.join(repo, 'packages/ui-kit'))).toEqual([
      expect.stringContaining(file),
    ]);
  });

  it('allows the wrappers to import src/ui', () => {
    const repo = repoWith(
      'packages/ui-kit/src/common/button/CommonButton.ts',
      "import B from '../../ui/button/Button.vue';",
    );
    expect(forbiddenImports(repo, path.join(repo, 'packages/ui-kit'))).toEqual([]);
  });

  it('does not report a sibling directory that merely starts with "ui" (e.g. src/uiExtras)', () => {
    const repo = repoWith('packages/ui-kit/src/uiExtras/thing.ts', "import { x } from './other';");
    expect(forbiddenImports(repo, path.join(repo, 'packages/ui-kit'))).toEqual([]);
  });

  it('reports a bare import of the src/ui directory itself', () => {
    const repo = repoWith('packages/ui-kit/src/gallery/Demo.ts', "import '../ui';");
    expect(forbiddenImports(repo, path.join(repo, 'packages/ui-kit'))).toEqual([
      expect.stringContaining('packages/ui-kit/src/gallery/Demo.ts'),
    ]);
  });
});

describe('relativize', () => {
  const src = path.resolve('/repo/packages/ui-kit/src');
  const file = path.join(src, 'ui/sheet/SheetContent.vue');

  it('fits the CLI\'s "#ui-kit/" imports to the import rule: relative up to a sibling folder, the prefix deeper', () => {
    const before =
      'import { cn } from "#ui-kit/lib/utils"\nimport { Button } from \'#ui-kit/ui/button\'\nimport X from \'#ui-kit/ui/sheet/X.vue\'\nimport { Y } from "@lucide/vue"';
    expect(relativize(file, before, src)).toBe(
      'import { cn } from "#ui-kit/lib/utils"\nimport { Button } from \'../button\'\nimport X from \'./X.vue\'\nimport { Y } from "@lucide/vue"',
    );
  });

  it('treats the CLI\'s default "@/" alias the same way', () => {
    const before = 'import { cn } from "@/lib/utils"\nimport { Button } from \'@/ui/button\'';
    expect(relativize(file, before, src)).toBe(
      'import { cn } from "#ui-kit/lib/utils"\nimport { Button } from \'../button\'',
    );
  });
});

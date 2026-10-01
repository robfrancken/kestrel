// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { forbiddenImports, missingWrappers } from '../check.mjs';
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
    ['packages/app/src/view.ts', "import { Button } from '@freetable/ui-kit/ui/button';"],
    [
      'packages/ui-kit/src/gallery/Demo.vue',
      '<script setup lang="ts">\nimport { Button } from \'../ui/button\';\n</script>',
    ],
    ['packages/ui-kit/test/x.test.ts', "const m = await import('../src/ui/button');"],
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
  it('rewrites the CLI\'s "@/" imports relative to each file', () => {
    const src = path.resolve('/repo/packages/ui-kit/src');
    const file = path.join(src, 'ui/sheet/SheetContent.vue');
    const before =
      'import { cn } from "@/lib/utils"\nimport { Button } from \'@/ui/button\'\nimport { X } from "@lucide/vue"';
    expect(relativize(file, before, src)).toBe(
      'import { cn } from "../../lib/utils"\nimport { Button } from \'../button\'\nimport { X } from "@lucide/vue"',
    );
  });
});

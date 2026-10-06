// @vitest-environment node
/// <reference types="node" />
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ESLint } from 'eslint';
import { beforeAll, describe, expect, it } from 'vitest';

// WP 0.3 acceptance criterion 3: the repository's real ESLint configuration (the root config, and this package's
// own config inside packages/ui-kit) stops anything outside src/common from importing the shadcn-vue parts.
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const eslint = new ESLint({ cwd: repoRoot });

// The first lint loads the whole config (typescript-eslint, the plugins): about 1s alone, but well past the 5s test
// timeout when the full suite loads the machine. Pay that here, under a hook timeout sized for it.
beforeAll(async () => {
  await eslint.lintText('', { filePath: path.join(repoRoot, 'packages/rpc/src/__lint_probe__.ts') });
}, 60_000);

/** Lints `code` as if it lived at `file` (a virtual "__lint_probe__" file, linted without type information). */
async function boundaryMessages(file: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: path.join(repoRoot, file) });
  return (result?.messages ?? []).filter((m) => m.ruleId === 'suite/boundaries').map((m) => m.message);
}

describe('only src/common may import src/ui (spec 03 §2.4)', () => {
  it.each([
    ['packages/app/src/__lint_probe__.ts', "import { Button } from '@suite/ui-kit/ui/button';"],
    ['packages/grid/src/__lint_probe__.ts', "import { Button } from '@suite/ui-kit/ui/button';"],
    ['packages/ui-kit/src/gallery/__lint_probe__.ts', "import { Button } from '../ui/button';"],
    ['packages/ui-kit/src/gallery/__lint_probe__.ts', "import { Button } from '@suite/ui-kit/ui/button';"],
  ])('reports %s importing a shadcn part', async (file, importLine) => {
    const messages = await boundaryMessages(file, `${importLine}\nexport const x = Button;\n`);
    expect(messages).toEqual([expect.stringContaining('Common* wrappers')]);
  });

  it('lets the wrappers import the parts they wrap', async () => {
    const code = "import { Button } from '../../ui/button';\nexport const x = Button;\n";
    expect(await boundaryMessages('packages/ui-kit/src/common/button/__lint_probe__.ts', code)).toEqual([]);
  });

  it('lets other packages use the wrappers', async () => {
    const code = "import { CommonButton } from '@suite/ui-kit';\nexport const x = CommonButton;\n";
    expect(await boundaryMessages('packages/app/src/__lint_probe__.ts', code)).toEqual([]);
  });
});

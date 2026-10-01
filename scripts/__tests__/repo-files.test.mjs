import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (/** @type {string} */ file) => readFileSync(path.join(root, file), 'utf8');

describe('repository files (WP 0.1 items 13–15)', () => {
  it.each([
    'LICENSE',
    'README.md',
    'CONTRIBUTING.md',
    'SECURITY.md',
    'CODE_OF_CONDUCT.md',
    '.github/CODEOWNERS',
    '.superset/config.json',
    '.superset/link-docs.sh',
  ])('%s exists', (file) => {
    expect(existsSync(path.join(root, file))).toBe(true);
  });

  it('licenses the project under MIT', () => {
    expect(read('LICENSE')).toMatch(/^MIT License/);
  });

  it('asks for the maintainer on security-sensitive paths (spec 04 §7)', () => {
    const owners = read('.github/CODEOWNERS');
    for (const sensitive of [
      '/packages/ssh/',
      '/packages/core/src/runtime/',
      '/packages/core/src/store/',
      '/packages/core/src/transfer/',
      '/apps/desktop/src/main/',
      '/apps/desktop/src/preload/',
    ]) {
      expect(owners).toContain(sensitive);
    }
  });

  it('sets up Superset workspaces without tearing down the shared test environment', () => {
    const config = JSON.parse(read('.superset/config.json'));
    expect(config.setup).toEqual(['sh .superset/link-docs.sh', 'pnpm install']);
    expect(JSON.stringify(config.teardown ?? [])).not.toMatch(/test:env|docker/);
  });

  // docs/superpowers is the maintainer's local planning folder. It isn't in git, so each
  // worktree gets it as a symlink to the main checkout's copy.
  it.skipIf(process.platform === 'win32')(
    'links the local planning docs into a worktree and leaves the main checkout alone',
    () => {
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'freetable-link-docs-'));
      const main = path.join(tmp, 'main');
      const worktree = path.join(tmp, 'worktree');
      // GIT_* variables (set inside git hooks, for example) would point git at this repository.
      const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
      const run = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {string} */ cwd) =>
        execFileSync(cmd, args, { cwd, env, stdio: 'pipe' });
      const git = (/** @type {string[]} */ args) => run('git', args, main);
      try {
        mkdirSync(path.join(main, 'docs', 'superpowers'), { recursive: true });
        writeFileSync(path.join(main, 'docs', 'superpowers', 'README.md'), 'spec\n');
        git(['init', '-q', '-b', 'main']);
        // Keep the user's global git settings (identity, signing, hooks) out of the way.
        git(['config', 'user.name', 'test']);
        git(['config', 'user.email', 'test@example.com']);
        git(['config', 'commit.gpgsign', 'false']);
        git(['config', 'core.hooksPath', path.join(tmp, 'no-hooks')]);
        git(['commit', '-q', '--allow-empty', '-m', 'init']);
        git(['worktree', 'add', '-q', '-b', 'wp/test', worktree]);

        const script = path.join(root, '.superset', 'link-docs.sh');
        run('sh', [script], worktree);
        run('sh', [script], worktree); // running it again replaces the link instead of failing
        run('sh', [script], main);

        const link = path.join(worktree, 'docs', 'superpowers');
        expect(lstatSync(link).isSymbolicLink()).toBe(true);
        expect(realpathSync(link)).toBe(realpathSync(path.join(main, 'docs', 'superpowers')));
        expect(lstatSync(path.join(main, 'docs', 'superpowers')).isDirectory()).toBe(true);
        expect(existsSync(path.join(main, 'docs', 'superpowers', 'superpowers'))).toBe(false);
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    },
  );

  it('has no unfilled placeholders in the code of conduct', () => {
    expect(read('CODE_OF_CONDUCT.md')).not.toMatch(/\[INSERT/);
  });

  it('lists the real commands in AGENTS.md', () => {
    const agents = read('AGENTS.md');
    for (const command of [
      'pnpm dev',
      'pnpm test',
      'pnpm test:electron',
      'pnpm test:env:up',
      'pnpm package',
    ]) {
      expect(agents).toContain(command);
    }
    expect(agents).not.toMatch(/WP 0\.1\) fills in this section/);
  });
});

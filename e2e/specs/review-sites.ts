import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { brand } from '@suite/brand';
import type { CoreClient } from '@suite/rpc';

import { test } from '../fixtures/app';
import type { PickPaths } from '../fixtures/dialogs';
import { confirmPrompts, userFolder } from './helpers';

// What the review e2e specs that run a pull request as a branch site share (review design §5.2, WP 14.7; review Phase
// 3 plan §3.6, WP 14.16): a fixture repository whose local bare remote holds main and #128's head, its Project, and
// the clean-up of the branch sites a test ran.

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=Tester', '-c', 'user.email=tester@example.com', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();
}

/**
 * A checkout of a plain PHP site whose origin is a local bare repository holding main and #128's head at
 * refs/pull/128/head, as GitHub keeps a pull request's. Its project file names acme/shop, with `sites` as its sites
 * section when given; `files` are committed on main too, and `local` files are written into the checkout only (its
 * `.env`, which a branch run copies). Returns the checkout and #128's head commit. It has no composer.json, as
 * sites-branch.spec.ts's site has none: a branch run then has no Composer step, which would run whichever `composer`
 * the machine's PATH has (on the dev run's Mac, a container tool's shim that fails: dev run of 2026-11-15).
 */
export function fixtureRepository(
  options: { sites?: object; files?: Record<string, string>; local?: Record<string, string> } = {},
): { root: string; head: string } {
  const folder = userFolder();
  const remote = path.join(folder, 'shop.git');
  const root = path.join(folder, 'shop');
  mkdirSync(remote, { recursive: true });
  mkdirSync(path.join(root, 'public'), { recursive: true });
  mkdirSync(path.join(root, `.${brand.executableName}`), { recursive: true });
  git(remote, 'init', '--bare', '--quiet');
  git(root, 'init', '--quiet', '--initial-branch=main');
  writeFileSync(path.join(root, 'public', 'index.php'), "<?php echo 'shop on main';\n");
  for (const [file, text] of Object.entries(options.files ?? {})) writeFileSync(path.join(root, file), text);
  writeFileSync(
    path.join(root, `.${brand.executableName}`, 'project.json'),
    `${JSON.stringify(
      {
        version: 1,
        name: 'shop',
        environments: [{ key: 'local', name: 'Local', tag: 'local' }],
        review: { repository: 'github.com/acme/shop' },
        ...(options.sites === undefined ? {} : { sites: options.sites }),
      },
      null,
      2,
    )}\n`,
  );
  const local = Object.keys(options.local ?? {});
  if (local.length > 0) writeFileSync(path.join(root, '.gitignore'), `${local.join('\n')}\n`);
  git(root, 'add', '--all');
  git(root, 'commit', '--quiet', '--message', 'The shop');
  for (const [file, text] of Object.entries(options.local ?? {})) writeFileSync(path.join(root, file), text);
  git(root, 'remote', 'add', 'origin', remote);
  git(root, 'push', '--quiet', 'origin', 'main');
  git(root, 'checkout', '--quiet', '-b', 'feature/refunds');
  writeFileSync(path.join(root, 'public', 'index.php'), "<?php echo 'shop with bulk refunds';\n");
  git(root, 'commit', '--quiet', '--all', '--message', 'Add bulk refunds');
  const head = git(root, 'rev-parse', 'HEAD');
  git(root, 'push', '--quiet', 'origin', 'HEAD:refs/pull/128/head');
  git(root, 'checkout', '--quiet', 'main');
  git(root, 'branch', '--quiet', '-D', 'feature/refunds');
  return { root, head };
}

export async function seedProject(core: CoreClient, pick: PickPaths, root: string): Promise<string> {
  await pick('project', [root]);
  return (await core.projects.create({ rootPath: root })).id;
}

/** Skips the test while the core doesn't run branches yet (WP 13.7 answers sites.branches.*; before it, UNSUPPORTED). */
export async function needRunBranchCore(core: CoreClient, projectId: string): Promise<void> {
  const served = await core.sites.branches.get({ projectId, branch: 'pr-128' }).then(
    () => true,
    // The client rejects with the core's SuiteError, a plain object with a `code`.
    (error: unknown) => (error as { code?: unknown } | null)?.code !== 'UNSUPPORTED',
  );
  test.skip(!served, 'The core answers UNSUPPORTED for sites.branches.*: it needs WP 13.7.');
}

/** Removes a branch site the test ran (its processes, worktree and database), so its ports are free again. */
export async function removeBranchSite(
  core: CoreClient,
  projectId: string,
  branch = 'pr-128',
): Promise<void> {
  const site = await core.sites.branches.get({ projectId, branch }).catch(() => null);
  if (!site) return;
  const plan = await core.sites.branches.plan({ kind: 'remove', siteId: site.id });
  // Removing is destructive: the ladder asks this client to confirm, and apply waits for the answer.
  const offPrompts = confirmPrompts(core);
  const done = new Promise<void>((resolve) => {
    const off = core.on('sites.branches.finished', ({ siteId }) => {
      if (siteId !== site.id) return;
      off();
      resolve();
    });
  });
  try {
    await core.sites.branches.apply({
      planId: plan.planId,
      ...(plan.approval.typedText === null ? {} : { typed: plan.approval.typedText }),
    });
    await done;
  } finally {
    offPrompts();
  }
}

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { brand } from '@suite/brand';
import type { RepoRef } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { startFakeGitHub, type FakeGitHub, type RecordedRequest } from '@suite/fake-github';

import { test as base } from '../fixtures/app';
import type { PickPaths } from '../fixtures/dialogs';
import { userFolder } from './helpers';

// What the review applet's e2e specs share (review design §5.2): the fake GitHub (test/fake-github, a loopback server
// started per test before the app, whose address the core reads from SUITE_TEST_GITHUB_URL), the device-flow sign-in
// it approves on the first poll, what it recorded, and a Project whose project file names acme/shop. The fake seeds
// acme/shop with #128 (review requested, head 3f2a1c0), #131 from a fork (approved at 5c4d3e2, now at 9b8e7d1, its two
// new commits touching the refunds step's paths), #132 a draft, #134 by the signed-in user ana (two checkboxes in its
// description), and #120 merged as e1e2e3f with ana's approval; 7e7e7e0 is inside #120 and d0d1d2d was pushed
// directly. Not a spec file: Playwright runs only *.spec.ts.

export const test = base.extend<{ github: FakeGitHub }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring pattern.
  github: async ({}, use) => {
    const fake = await startFakeGitHub();
    process.env['SUITE_TEST_GITHUB_URL'] = fake.url;
    // The fake is on loopback, which the Network ledger lists only in a test build that asks for it (egress README).
    process.env['SUITE_EGRESS_LOOPBACK'] = 'listed';
    try {
      await use(fake);
    } finally {
      delete process.env['SUITE_TEST_GITHUB_URL'];
      delete process.env['SUITE_EGRESS_LOOPBACK'];
      await fake.close();
    }
  },
  // The fake must be listening, and its address in the environment, before the app launches.
  dataDir: async ({ github, dataDir }, use) => {
    void github;
    await use(dataDir);
  },
});

/** A full SHA from a fixture's short one, as the fixtures pad them. */
export const sha = (prefix: string): string => prefix.padEnd(40, '0');

export const SHOP: RepoRef = { host: 'github.com', owner: 'acme', name: 'shop' };
export const HEAD_128 = sha('3f2a1c0');

/** Signs in through the core's device flow against the fake, which approves on the first poll. */
export async function signIn(core: CoreClient): Promise<string> {
  const done = new Promise<string>((resolve, reject) => {
    const off = core.on('accounts.signIn.changed', (change) => {
      if (change.state === 'waiting' || change.state === 'slowDown') return;
      off();
      if (change.state === 'done' && change.accountId) resolve(change.accountId);
      else reject(new Error(`The sign-in ended ${change.state}`));
    });
  });
  await core.accounts.signIn.start({ kind: 'github' });
  return done;
}

/** The requests the fake recorded with `method` on a path matching `pattern`, oldest first. */
export const posted = (github: FakeGitHub, method: string, pattern: RegExp): RecordedRequest[] =>
  github.requests.filter((r) => r.method === method && pattern.test(r.path));

/** Every request that would change something on GitHub. */
export const writes = (github: FakeGitHub): RecordedRequest[] =>
  github.requests.filter((r) => r.method !== 'GET' && !r.path.startsWith('/login/'));

export const body = (request: RecordedRequest | undefined): Record<string, unknown> =>
  (request?.body ?? {}) as Record<string, unknown>;

/** A request's body as text, for what a posted Markdown says. */
export const bodyText = (request: RecordedRequest | undefined): string => JSON.stringify(body(request));

/** A Project folder named `shop` whose project file names acme/shop as its repository, opened as a Project. */
export async function seedProject(core: CoreClient, pick: PickPaths): Promise<string> {
  const root = path.join(userFolder(), 'shop');
  const projectFile = path.join(root, `.${brand.executableName}`, 'project.json');
  mkdirSync(path.dirname(projectFile), { recursive: true });
  writeFileSync(
    projectFile,
    `${JSON.stringify(
      {
        version: 1,
        name: 'shop',
        environments: [{ key: 'local', name: 'Local', tag: 'local' }],
        review: { repository: 'github.com/acme/shop' },
      },
      null,
      2,
    )}\n`,
  );
  await pick('project', [root]);
  return (await core.projects.create({ rootPath: root })).id;
}

import type { BranchPullRequest, HandoffEnvelope } from '@suite/contracts';
import { PROJECT_IDS } from '@suite/mock-core/testing';
import { flushPromises } from '@vue/test-utils';
import { vi } from 'vitest';

import {
  byTestId,
  mountTestApp,
  settle,
  waitFor as waitForElement,
  type TestApp,
} from '#app/shell/__tests__/harness';
import { discoverApplets, discoverFeatureLocales, discoverFeatures } from '#app/shell/registry';
import type { RunBranchPayload } from '../composables/site';

vi.setConfig({ testTimeout: 30_000 });

// Mounts the whole app (every applet and feature, from discovery) on the mock core's `review` scenario: ana signed in
// to github.com, acme/shop with #128, #131 (a fork, approved two commits ago), #132 (a draft whose head moves once a
// session starts) and #134 (ana's own, on release/1.x with an invalid checklist). `review-empty` is signed out.

export { byTestId, settle, type TestApp };

export async function mountReview(
  options: {
    /** `sites` has the shop Project's main site (WP 14.7), and a token account in place of ana's. */
    scenario?: 'review' | 'review-empty' | 'sites';
    project?: boolean;
    /** False leaves out the sites applet's features, so nothing registers its sites.runBranch hand-off. */
    sites?: boolean;
    /** False leaves out the deploy applet's features, so nothing registers deploy.deploy. */
    deploy?: boolean;
  } = {},
): Promise<TestApp> {
  const app = await mountTestApp({
    applets: discoverApplets(),
    features: discoverFeatures().filter(
      (entry) =>
        (options.sites !== false || entry.applet !== 'sites') &&
        (options.deploy !== false || entry.applet !== 'deploy'),
    ),
    catalogs: discoverFeatureLocales(),
    scenario: options.scenario ?? 'review',
  });
  if (options.scenario === 'sites')
    await app.shell.core.client.accounts.addToken({ kind: 'github', token: 'ghp_review_tests' });
  if (options.project !== false && options.scenario !== 'review-empty')
    app.shell.workspace.setActiveProject({ projectId: PROJECT_IDS.shop, environmentKey: 'local' });
  // Every feature's overlays load lazily: let them finish before a test can end.
  await settle(200);
  await app.shell.commands.execute('app.switchApplet', { appletId: 'review' });
  await settle();
  return app;
}

// Lazy components and the core's calls behind them can take a while in a busy full run.
const WAIT_MS = 10_000;

export const waitFor = (id: string, timeoutMs = WAIT_MS): Promise<HTMLElement> =>
  waitForElement(id, timeoutMs);

export async function until(check: () => boolean, timeoutMs = WAIT_MS): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out');
    await settle(10);
  }
}

export async function click(testId: string): Promise<void> {
  (await waitFor(testId)).click();
  await flushPromises();
}

/** Opens a pull request from the list (going back to it first from another one's page) and waits for its page. */
export async function openPull(number: number): Promise<void> {
  if (byTestId('review.session.back')) await click('review.session.back');
  await click(`review.pulls.item.${number}`);
  await waitFor('review.session.header');
}

/** Opens a pull request and starts a session on it with its default checklist. */
export async function startSession(number: number): Promise<void> {
  await openPull(number);
  await click('review.session.start');
  await waitFor('review.checklist');
}

/** A keydown on an element, as the keyboard sends it. */
export function press(element: Element, key: string, init: KeyboardEventInit = {}): void {
  element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
}

/** Types `value` into an input or textarea, as v-model hears it. */
export function type(element: HTMLElement, value: string): void {
  (element as HTMLInputElement).value = value;
  element.dispatchEvent(new Event('input'));
}

/**
 * The whole app, sites' Run branch hand-off with it, on the `review` scenario, or on `sites` (the shop Project's main
 * site, so a branch site has a web process and a URL). `handed` records what review hands sites.runBranch, which still
 * runs. The shop Project is active unless `project` is false.
 */
export async function mountWithSites(
  handed: HandoffEnvelope<RunBranchPayload>[],
  options: { scenario?: 'review' | 'sites'; project?: boolean } = {},
): Promise<TestApp> {
  const mounted = await mountReview(options);
  const commands = mounted.shell.featureContext.commands;
  const execute = commands.execute.bind(commands);
  vi.spyOn(commands, 'execute').mockImplementation((commandId, args) => {
    if (commandId === 'sites.runBranch') handed.push(args as HandoffEnvelope<RunBranchPayload>);
    return execute(commandId, args);
  });
  return mounted;
}

/** What sites' Run branch dialog does when the user presses Run: plan the hand-off's run, then apply that plan. */
export async function pressRun(
  app: TestApp,
  payload: { branch: string; remoteRef?: string; pullRequest?: BranchPullRequest },
  environmentKey = 'local',
): Promise<{ runId: string; siteId: string }> {
  const core = app.shell.core.client;
  const plan = await core.sites.branches.plan({
    kind: 'create',
    projectId: PROJECT_IDS.shop,
    environmentKey,
    ...payload,
  });
  return core.sites.branches.apply({ planId: plan.planId });
}

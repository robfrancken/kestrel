import type { HandoffEnvelope } from '@suite/contracts';
import { PROJECT_IDS } from '@suite/mock-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useSessionStore } from '../stores/session';
import { byTestId, click, mountReview, settle, startSession, until, waitFor, type TestApp } from './helpers';

// Review Phase 3 plan §3.5 (2.74.0, WP 14.19): the image CI built from the tested commit (the mock has one for
// even-numbered pull requests). Run image hands it to sites' Run image dialog, which plans and runs nothing on arrival;
// the session then tests on that image, and finds its site by digest once it has run. Without one, the panel says why.
// A designer's link offers Run image first; Set up images in CI… shows the workflow to copy.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

const textOf = (id: string): string => byTestId(id)?.textContent?.trim() ?? '';

/** Records sites.runImage's envelopes, and runs the command as it is. */
function watchRunImage(mounted: TestApp): HandoffEnvelope<Record<string, unknown>>[] {
  const handed: HandoffEnvelope<Record<string, unknown>>[] = [];
  const commands = mounted.shell.featureContext.commands;
  const execute = commands.execute.bind(commands);
  vi.spyOn(commands, 'execute').mockImplementation((commandId, args) => {
    if (commandId === 'sites.runImage') handed.push(args as HandoffEnvelope<Record<string, unknown>>);
    return execute(commandId, args);
  });
  return handed;
}

describe('Run image', () => {
  it('hands #128’s image to sites by its digest, then tests on its site once it runs', async () => {
    app = await mountReview({ scenario: 'sites' });
    const handed = watchRunImage(app);
    await startSession(128);
    await click('review.target.runImage');
    expect(handed).toHaveLength(1);
    expect(handed[0]).toMatchObject({
      projectId: PROJECT_IDS.shop,
      payload: { reference: 'ghcr.io/acme/shop', pullRequest: { number: 128 } },
    });
    expect(String(handed[0]?.payload['digest'])).toMatch(/^sha256:[0-9a-f]{64}$/);
    await until(() => useSessionStore().session?.target.kind === 'image');
    // sites' dialog shows the plan; nothing ran.
    await waitFor('sites.image.plan');
    expect((await app.shell.core.client.sites.list({})).some((site) => site.image !== null)).toBe(false);
    await until(() => byTestId('sites.image.run')?.getAttribute('aria-disabled') !== 'true');
    await click('sites.image.run');
    await click('projects.confirm.run');
    await waitFor('sites.image.outcome');
    await until(() => {
      const target = useSessionStore().session?.target;
      return target?.kind === 'image' && target.siteId !== null;
    }, 15_000);
  });

  it('says why there is none: no image for the tested commit yet', async () => {
    app = await mountReview({ scenario: 'sites' });
    await startSession(131);
    await waitFor('review.target.imageNote');
    const sha = useSessionStore().session?.testedSha.slice(0, 7) ?? '';
    expect(textOf('review.target.imageNote')).toBe(`No image for ${sha} yet: CI hasn’t built it.`);
    expect(byTestId('review.target.runImage')).toBeNull();
  });

  it('comes first for a designer’s link, which still starts nothing', async () => {
    app = await mountReview({ scenario: 'sites' });
    const handed = watchRunImage(app);
    await app.shell.commands.execute('review.testPullRequest', {
      projectId: PROJECT_IDS.shop,
      payload: { pr: '128', target: 'image' },
    });
    await click('review.session.start');
    const card = await waitFor('review.target.runImage');
    expect(card.classList.contains('order-first')).toBe(true);
    await settle();
    expect(handed).toEqual([]);
  });
});

describe('Set up images in CI…', () => {
  it('shows the workflow that records the image on the commit, to copy', async () => {
    app = await mountReview({ scenario: 'sites' });
    await startSession(128);
    await click('review.image.workflow.open');
    const text = await waitFor('review.image.workflow.text');
    expect(text.textContent).toContain('context=preview-image');
    expect(text.textContent).toContain('ghcr.io');
    const write = vi.spyOn(app.shell.platform.clipboard, 'writeText').mockResolvedValue(undefined);
    await click('review.image.workflow.copy');
    expect(write).toHaveBeenCalledWith(expect.stringContaining('name: Preview image'));
  });
});

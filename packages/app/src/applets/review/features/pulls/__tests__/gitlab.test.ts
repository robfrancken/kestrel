import { afterEach, describe, expect, it } from 'vitest';

import { useReviewStore } from '../stores/review';
import { byTestId, click, mountReview, openPull, until, waitFor, type TestApp } from './helpers';

// Review Phase 3 plan §3.3 (PR 12, REVIEW-22) on the mock's gitlab.com: acme/web/storefront, a project in a subgroup,
// with !12 (asking ana's review), !14 and !15. The panel says merge request, !12 and GitLab where GitHub's words would
// be wrong; everything else is as on GitHub.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const storefront = { host: 'gitlab.com', owner: 'acme/web', name: 'storefront' };
const text = (id: string): string => byTestId(id)?.textContent?.trim() ?? '';

describe('a GitLab project', () => {
  it('lists merge requests as !12, and opens one with GitLab’s words', async () => {
    app = await mountReview({ project: false });
    await useReviewStore().chooseRepository(storefront);
    await waitFor('review.pulls.item.12');
    expect(text('review.pulls.item.12')).toContain('!12');
    expect(text('review.pulls.item.12')).not.toContain('#12');
    expect(text('review.pulls.header')).toContain('Merge requests');
    expect(byTestId('review.pulls.list')?.getAttribute('aria-label')).toBe('Open merge requests');
    await openPull(12);
    expect(text('review.session.header')).toContain('!12');
    expect(text('review.session.back')).toBe('Merge requests');
    await click('review.session.header.more');
    expect(text('review.session.openOnGitHub')).toContain('Open on GitLab');
  });

  it('titles its palette commands in GitLab’s words too (UI clarity audit 2, item 31)', async () => {
    app = await mountReview({ project: false });
    const title = (id: string): string =>
      app?.shell.i18n.global.t(app.shell.commands.get(id)?.title ?? id) ?? '';
    expect(title('review.openOnGitHub')).toBe('Open on GitHub');
    await useReviewStore().chooseRepository(storefront);
    await waitFor('review.pulls.item.12');
    expect(title('review.openOnGitHub')).toBe('Open on GitLab');
    expect(title('review.refresh')).toBe('Refresh merge requests');
    expect(title('review.chooseRepository')).toBe('Choose a repository…');
  });

  it('keeps GitHub’s words for a GitHub repository', async () => {
    app = await mountReview();
    await waitFor('review.pulls.item.128');
    expect(text('review.pulls.item.128')).toContain('#128');
    await openPull(128);
    await click('review.session.header.more');
    await until(() => text('review.session.openOnGitHub') !== '');
    expect(text('review.session.openOnGitHub')).toContain('Open on GitHub');
  });
});

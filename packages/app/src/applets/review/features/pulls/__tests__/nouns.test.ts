import { describe, expect, it } from 'vitest';

import { hostKey } from '../composables/nouns';

// Review Phase 3 plan §3.3 (PR 12, REVIEW-22): on GitLab the panel says merge request, !12 and GitLab where GitHub's
// words would be wrong. A key with a GitLab wording (review.gitlab.*) is used for a GitLab account; every other key,
// and every key for GitHub or no account, stays as it is.

const known = new Set(['review.gitlab.pull.number', 'review.gitlab.command.openOnGitHub']);
const te = (key: string): boolean => known.has(key);

describe('hostKey', () => {
  it('takes GitLab’s wording for a GitLab account, where there is one', () => {
    expect(hostKey('review.pull.number', { kind: 'gitlab' }, te)).toBe('review.gitlab.pull.number');
    expect(hostKey('review.command.openOnGitHub', { kind: 'gitlab' }, te)).toBe(
      'review.gitlab.command.openOnGitHub',
    );
    expect(hostKey('review.pull.title', { kind: 'gitlab' }, te)).toBe('review.pull.title');
  });

  it('keeps GitHub’s wording for GitHub and for no account', () => {
    expect(hostKey('review.pull.number', { kind: 'github' }, te)).toBe('review.pull.number');
    expect(hostKey('review.pull.number', null, te)).toBe('review.pull.number');
  });
});

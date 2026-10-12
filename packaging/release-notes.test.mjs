// Run with `node --test packaging/release-notes.test.mjs`.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { previousTag, releaseNotes, whatsNewExcerpt } from './release-notes.mjs';

// `git log --first-parent --format=%s%n%b`: merge commits carry the PR title in their body; squash merges in their
// subject.
const log = `Merge pull request #45 from acme/chore/perf-marks
test(perf): welcome-interactive and grid-first-rows marks (WP 1.9)

Merge pull request #43 from acme/wp/1.9c-grid-editing
feat(grid): inline editing with a pending-changes bar (WP 1.9c)
fix(core): close idle sessions on disconnect (#41)
feat!: drop the legacy settings file
docs(checkpoints): record checkpoint C1
Merge pull request #40 from acme/wp/odd
Not a conventional title
`;

describe('releaseNotes', () => {
  const notes = releaseNotes(log);

  it('groups conventional PR titles under headings, features first', () => {
    assert.equal(
      notes,
      `## Features

- **grid:** inline editing with a pending-changes bar (WP 1.9c)
- drop the legacy settings file

## Fixes

- **core:** close idle sessions on disconnect (#41)

## Other changes

- **perf:** welcome-interactive and grid-first-rows marks (WP 1.9)
- **checkpoints:** record checkpoint C1
`,
    );
  });

  it('says so when nothing changed', () => {
    assert.equal(releaseNotes(''), 'No changes.\n');
  });
});

describe('whatsNewExcerpt', () => {
  it('keeps the features and fixes as a short list without headings or scopes', () => {
    assert.equal(
      whatsNewExcerpt(releaseNotes(log)),
      `- Inline editing with a pending-changes bar
- Drop the legacy settings file
- Close idle sessions on disconnect
`,
    );
  });

  it('caps the list', () => {
    const many = Array.from({ length: 20 }, (_, i) => `feat: thing ${i}`).join('\n');
    const excerpt = whatsNewExcerpt(releaseNotes(many), 5);
    assert.equal(excerpt.trim().split('\n').length, 6);
    assert.match(excerpt, /…and 15 more\.\n$/);
  });

  it('returns null when there are no features or fixes', () => {
    assert.equal(whatsNewExcerpt(releaseNotes('docs: typo')), null);
  });
});

describe('previousTag', () => {
  const tags = ['v1.0.0', 'v1.0.1', 'v1.1.0-beta.1', 'v1.1.0-beta.2', 'v1.1.0', 'v1.2.0-beta.1'];

  it('skips betas for a stable release, so its notes cover everything since the last stable', () => {
    assert.equal(previousTag('v1.1.0', tags), 'v1.0.1');
  });

  it('takes the tag just before a beta, beta or not', () => {
    assert.equal(previousTag('v1.1.0-beta.2', tags), 'v1.1.0-beta.1');
    assert.equal(previousTag('v1.1.0-beta.1', tags), 'v1.0.1');
    assert.equal(previousTag('v1.2.0-beta.1', tags), 'v1.1.0');
  });

  it('returns null for a ref that is not a version tag', () => {
    assert.equal(previousTag('HEAD', tags), null);
  });

  it('returns null for the first release', () => {
    assert.equal(previousTag('v1.0.0', tags), null);
  });
});

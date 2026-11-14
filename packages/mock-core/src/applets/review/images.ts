import type { ReviewSessionImage } from '@suite/contracts';

import type { MockState } from '#mock-core/runtime/state';
import { session } from './sessions';

// A pull request's image in the mock (2.74.0; review Phase 3 plan §3.5): the CI's `preview-image` status on the tested
// commit. Even-numbered pull requests have one, from the code host's registry, set by the CI's bot, by a digest made
// from the commit; odd ones say CI hasn't built it yet.

const registryOf = (host: string): string =>
  host === 'github.com' ? 'ghcr.io' : host === 'gitlab.com' ? 'registry.gitlab.com' : `registry.${host}`;

export function imageForSession(mock: MockState, sessionId: string): ReviewSessionImage {
  const s = session(mock, sessionId);
  const sha = s.testedSha;
  if (s.number % 2 === 1) return { sha, image: null, problem: 'notBuilt' };
  const { host, owner, name } = s.repository;
  return {
    sha,
    image: {
      reference: `${registryOf(host)}/${owner}/${name}`.toLowerCase(),
      digest: `sha256:${`${sha}${sha}`.slice(0, 64)}`,
      builtBy: host === 'gitlab.com' ? 'gitlab-ci' : 'github-actions[bot]',
      at: mock.iso(),
    },
    problem: null,
  };
}

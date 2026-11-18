import { defineMockHandlers } from '#mock-core/runtime/define';
import { createRepoKey, getRepoKey, trustHost } from '../env';

// The deploy key (deploy Phase 2 plan §3.6): created on the Server, its public half shown, and the git host trusted by
// the fingerprint the user saw.

export default defineMockHandlers({
  'deploy.repoKey.get': (params, { mock }) => getRepoKey(mock, params),
  'deploy.repoKey.create': (params, { mock, origin, signal }) => createRepoKey(mock, params, origin, signal),
  'deploy.repoKey.trustHost': (params, { mock, origin, signal }) => trustHost(mock, params, origin, signal),
});

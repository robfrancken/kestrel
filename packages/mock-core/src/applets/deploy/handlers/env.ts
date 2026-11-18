import { defineMockHandlers } from '#mock-core/runtime/define';
import { changedSince, envKeys, setEnv } from '../env';

// The write-only .env key editor (deploy Phase 2 plan §3.6): names only, and values never come back.

export default defineMockHandlers({
  'deploy.env.keys': (params, { mock }) => envKeys(mock, params),
  'deploy.env.set': (params, { mock, origin, signal }) => setEnv(mock, params, origin, signal),
  'deploy.env.changedSince': (params, { mock }) => changedSince(mock, params),
});

import { pendingHandlers } from '#core/server/handlers';

// The write-only .env key editor and the keys changed since the last good deploy (deploy Phase 2 plan §3.6). They land
// in WP 15.10a (Phase 2 PR 5); until then they reject UNSUPPORTED.

export default pendingHandlers('15.10a', ['deploy.env.keys', 'deploy.env.set', 'deploy.env.changedSince']);

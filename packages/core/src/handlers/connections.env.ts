import { suiteError, type EnvPasswordSource } from '@suite/contracts';

import { pendingHandlers } from '../server/handlers';

// B7 (2.72.0): a connection form filled from a site's `.env`, which WP 13.23 builds; until then it is UNSUPPORTED, and
// so is a save or test that takes its password from `.env`: never one that goes on without it.
export function refuseEnvPassword(passwordFrom: EnvPasswordSource | undefined): void {
  if (passwordFrom !== undefined)
    throw suiteError('UNSUPPORTED', 'A password from .env is not implemented yet (WP 13.23)');
}

export default pendingHandlers('13.23', ['connections.fromEnv']);

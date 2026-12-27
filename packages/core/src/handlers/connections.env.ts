import { suiteError } from '@suite/contracts';

import { defineHandlers } from '../server/handlers';
import { connectionFromEnv } from '../importers/site-env';

// B7 (2.72.0; WP 13.23): the connection form filled from a site's `.env` (importers/site-env.ts). A save or test that
// takes its password from `.env` goes through withEnvPassword in connections.store.ts and connections.runtime.ts.
// 2.84.0: a Project's root `.env` is UNSUPPORTED until its build lands.
export default defineHandlers({
  'connections.fromEnv': async (params, { services }) => {
    if (!('siteId' in params))
      throw suiteError('UNSUPPORTED', "A connection from a Project's .env is not implemented yet");
    return connectionFromEnv(services, params.siteId);
  },
});

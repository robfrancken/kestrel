import { defineHandlers } from '../server/handlers';
import { connectionFromEnv } from '../importers/site-env';

// B7 (2.72.0; WP 13.23): the connection form filled from a site's `.env` (importers/site-env.ts). A save or test that
// takes its password from `.env` goes through withEnvPassword in connections.store.ts and connections.runtime.ts.
export default defineHandlers({
  'connections.fromEnv': ({ siteId }, { services }) => connectionFromEnv(services, siteId),
});

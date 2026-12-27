import { defineHandlers } from '../server/handlers';
import { connectionFromEnv, connectionFromProjectEnv } from '../importers/site-env';

// B7 (2.72.0; WP 13.23): the connection form filled from a site's `.env` (importers/site-env.ts). A save or test that
// takes its password from `.env` goes through withEnvPassword in connections.store.ts and connections.runtime.ts.
// 2.84.0: or from a Project's root `.env`, from the Project page's notice.
export default defineHandlers({
  'connections.fromEnv': async (params, { services }) =>
    'siteId' in params
      ? connectionFromEnv(services, params.siteId)
      : connectionFromProjectEnv(services, params.projectId),
});

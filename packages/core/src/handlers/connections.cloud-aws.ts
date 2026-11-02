import { defineHandlers } from '../server/handlers';
import { pendingCloudHandlers } from './connections.cloud-tools';

// connections.cloud.awsProfiles (WP 5.19, 2.45.0): the AWS CLI's profile names, for the tunnel and sign-in pickers.
// WP 5.19 PR 3 lists them through `aws`; until then it answers UNSUPPORTED.

export default defineHandlers(pendingCloudHandlers(['connections.cloud.awsProfiles']));

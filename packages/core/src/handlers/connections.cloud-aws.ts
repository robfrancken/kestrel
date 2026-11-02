import { programApprover } from '../programs/approve';
import { defineHandlers } from '../server/handlers';
import { awsProfiles } from '../tunnels/aws-ssm';
import { cloudToolSearch, ensureCloudTool } from '../tunnels/tools';

// connections.cloud.awsProfiles (WP 5.19 §3.2, §3.6): the AWS CLI's profile names, for the tunnel and sign-in pickers,
// from `aws configure list-profiles`, keeping only names that pass the profile rule. A configured `aws` runs only once
// approved, asked on the calling window; a missing one is TOOL_NOT_FOUND with the install hint.

export default defineHandlers({
  'connections.cloud.awsProfiles': async (_params, { services, origin, signal }) => {
    const search = cloudToolSearch(services.store.settings.get());
    const approve = programApprover({ windowId: origin.windowId, signal }, services);
    const aws = await ensureCloudTool('aws', { search, approve, phase: 'tunnel' });
    return { profiles: await awsProfiles(aws, { signal }) };
  },
});

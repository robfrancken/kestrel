import { CLOUD_TOOLS, type CloudToolStatus } from '@suite/contracts';

import { programApprover } from '../programs/approve';
import { defineHandlers } from '../server/handlers';
import { cloudToolSearch, cloudToolStatus } from '../tunnels/tools';

// connections.cloud.tools (WP 5.19, 2.45.0): each cloud tool's path, version and status (plan §3.1.3). ROB-121: a tool
// at a configured path runs nothing, not even `--version`, until the user approved it in main's "Run a program?" box,
// asked on the calling window one box at a time, as transfer.tools does; a declined one is `notApproved`.

export default defineHandlers({
  'connections.cloud.tools': async (_params, { services, origin, signal }) => {
    const search = cloudToolSearch(services.store.settings.get());
    const approve = programApprover({ windowId: origin.windowId, signal }, services);
    const tools: CloudToolStatus[] = [];
    // One at a time, so a second box never opens over the first.
    for (const tool of CLOUD_TOOLS) tools.push(await cloudToolStatus(tool, search, { approve, signal }));
    return { tools };
  },
});

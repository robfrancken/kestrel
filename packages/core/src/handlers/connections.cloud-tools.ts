import { CLOUD_TOOLS, suiteError, type CloudToolStatus, type CoreMethodName } from '@suite/contracts';

import { programApprover } from '../programs/approve';
import { defineHandlers, type CoreHandlerMap } from '../server/handlers';
import { cloudToolSearch, cloudToolStatus } from '../tunnels/tools';

// connections.cloud.tools (WP 5.19, 2.45.0): each cloud tool's path, version and status (plan §3.1.3). ROB-121: a tool
// at a configured path runs nothing, not even `--version`, until the user approved it in main's "Run a program?" box,
// asked on the calling window one box at a time, as transfer.tools does; a declined one is `notApproved`.

/** Cloud methods that reject with UNSUPPORTED (`data.reason: 'tunnel'`) until WP 5.19 implements them. */
export function pendingCloudHandlers(methods: readonly CoreMethodName[]): CoreHandlerMap {
  const stub = (method: string) => (): Promise<never> =>
    Promise.reject(
      suiteError('UNSUPPORTED', `${method} is not implemented yet (WP 5.19)`, { data: { reason: 'tunnel' } }),
    );
  return Object.fromEntries(methods.map((method) => [method, stub(method)]));
}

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

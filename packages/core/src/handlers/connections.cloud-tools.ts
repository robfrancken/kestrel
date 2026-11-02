import { suiteError, type CoreMethodName } from '@suite/contracts';

import { defineHandlers, type CoreHandlerMap } from '../server/handlers';

// connections.cloud.tools (WP 5.19, 2.45.0): each cloud tool's path, version and status. WP 5.19 PR 2 finds and
// approves the tools; until then it answers UNSUPPORTED, as the core refuses every cloud tunnel and sign-in.

/** Cloud methods that reject with UNSUPPORTED (`data.reason: 'tunnel'`) until WP 5.19 implements them. */
export function pendingCloudHandlers(methods: readonly CoreMethodName[]): CoreHandlerMap {
  const stub = (method: string) => (): Promise<never> =>
    Promise.reject(
      suiteError('UNSUPPORTED', `${method} is not implemented yet (WP 5.19)`, { data: { reason: 'tunnel' } }),
    );
  return Object.fromEntries(methods.map((method) => [method, stub(method)]));
}

export default defineHandlers(pendingCloudHandlers(['connections.cloud.tools']));

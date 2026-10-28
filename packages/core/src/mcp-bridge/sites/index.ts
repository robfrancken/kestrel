import type { BridgeMethodHandlers } from '../handlers';
import { getRequest, listRequests } from './requests';

// WP 5.18 PR 9 (MCP-8): the bridge's captured requests, read-only. `wrap` refuses them while the source is off
// (handlers.ts).
export const SITES_HANDLERS: BridgeMethodHandlers = {
  'bridge.requests.list': listRequests,
  'bridge.requests.get': getRequest,
};

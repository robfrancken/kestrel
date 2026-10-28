import type { BridgeMethodHandlers } from '../handlers';
import { listDeploys } from './deploys';

// WP 5.18 PR 10 (MCP-8): the bridge's deploy history, read-only. `wrap` refuses it while the source is off
// (handlers.ts).
export const DEPLOY_HANDLERS: BridgeMethodHandlers = {
  'bridge.deploys.list': listDeploys,
};

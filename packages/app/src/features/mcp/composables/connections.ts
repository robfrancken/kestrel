import type { McpAccess } from '@suite/contracts';

import type { ConnectionGroup, ConnectionRow } from '#app/shared/composables/connection-groups';

// Settings → Agents' connections (WP 5.18 plan §3.8 item 3): the shared grouping and protection
// (`#app/shared/composables/connection-groups`), each row with its MCP access.

export type McpConnectionRow = ConnectionRow<McpAccess>;
export type McpConnectionGroup = ConnectionGroup<McpAccess>;

/** What the opt-in dialog asks: `typed` for a protected connection, `again` for Confirm again. */
export interface OptInRequest {
  name: string;
  typed: boolean;
  preConnect: boolean;
  again: boolean;
}

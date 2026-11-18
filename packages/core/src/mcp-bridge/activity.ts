import { randomUUID } from 'node:crypto';

import { MCP_ACTIVITY_MAX, type McpActivity } from '@suite/contracts';

import type { EventBus } from '#core/services';

// WP 5.18 plan §3.9 (Q11): the last calls agents made, in memory only, each broadcast as `mcp.activity`. An entry names
// a tool, an agent, an outcome and a target (a connection's name, a finding id, a site's name or an environment key),
// never SQL or data. The console log has the statements; the timeline has protected refusals.

export interface ActivityLog {
  record(entry: Omit<McpActivity, 'id' | 'at'>): void;
  /** The newest `limit` entries, oldest first. */
  list(limit?: number): McpActivity[];
}

export function createActivityLog(events: EventBus): ActivityLog {
  const entries: McpActivity[] = [];
  return {
    record(entry) {
      const recorded: McpActivity = { id: randomUUID(), at: new Date().toISOString(), ...entry };
      entries.push(recorded);
      if (entries.length > MCP_ACTIVITY_MAX) entries.shift();
      events.broadcast('mcp.activity', recorded);
    },
    list: (limit = MCP_ACTIVITY_MAX) => entries.slice(-limit),
  };
}

import type { McpActivity } from '@suite/contracts';

// Settings → Agents' activity (WP 5.18 plan §3.8 item 6): the last 100 calls, newest first, as `mcp.activity` reports
// them. The core keeps 500 in memory (§3.9).

export const ACTIVITY_SHOWN = 100;

/** The list with `call` first, cut to the last 100; the same list when it already has the call. */
export function addActivity(list: McpActivity[], call: McpActivity): McpActivity[] {
  if (list.some((a) => a.id === call.id)) return list;
  return [call, ...list].slice(0, ACTIVITY_SHOWN);
}

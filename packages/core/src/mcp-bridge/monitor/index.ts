import type { BridgeMethodHandlers } from '../handlers';
import { lentMonitor, monitorHandlers } from './records';

// Server observability (WP 16.25): the bridge's monitor records, read-only. `wrap` refuses them while `mcp.monitor` is
// off (handlers.ts).
export const MONITOR_HANDLERS: BridgeMethodHandlers = monitorHandlers(lentMonitor);

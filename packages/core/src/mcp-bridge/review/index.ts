import type { BridgeMethodHandlers } from '../handlers';
import { getFinding, listFindings } from './findings';

// WP 5.18 PR 8 (14.14c, REVIEW-26): the bridge's review findings, read-only. `wrap` refuses them while the source is
// off (handlers.ts).
export const REVIEW_HANDLERS: BridgeMethodHandlers = {
  'bridge.findings.list': listFindings,
  'bridge.findings.get': getFinding,
};

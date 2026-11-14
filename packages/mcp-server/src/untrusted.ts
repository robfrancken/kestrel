// The envelope lives in @suite/egress (WP 5.16 plan §3.3.3), where the core's AI context uses it too; the MCP server's
// files keep importing it from here.

export { plainLabel, RESULT_DATA_MAX_BYTES, untrusted, type UntrustedParts } from '@suite/egress/untrusted';

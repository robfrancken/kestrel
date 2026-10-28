import type { DriverCapabilities } from '@suite/contracts';
import type { ServerInfo } from '@suite/driver-api';

import { postgresInfo } from './profiles/postgres';
import { securityCapabilitiesPostgres } from './security/capabilities';

// `capabilitiesFor` (spec 02 §7.1, WP 1.1 item 1): the descriptor's defaults describe Postgres 11 and later. The
// security descriptor follows the version (WP 5.11): MAINTAIN from 17, the INHERIT and SET options from 16.

/** Procedures (`CREATE PROCEDURE`, `prokind = 'p'`) arrived in Postgres 11. */
const PROCEDURES_SINCE = 110000;

export function postgresCapabilitiesFor(server: ServerInfo): DriverCapabilities {
  const defaults = postgresInfo.capabilities;
  const capabilities: DriverCapabilities = structuredClone(defaults);
  if (server.versionNumber !== null && server.versionNumber < PROCEDURES_SINCE)
    capabilities.objectKinds = capabilities.objectKinds.filter((kind) => kind !== 'procedure');
  capabilities.security = securityCapabilitiesPostgres(server.versionNumber);
  return capabilities;
}

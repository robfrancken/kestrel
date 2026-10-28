import type { DriverDescriptor } from '@suite/driver-api';

import { postgresCapabilitiesFor } from './capabilities';
import { cancelPostgres } from './cancel';
import { connectPostgres } from './connect';
import { postgresDialectFor } from './dialect';
import {
  locksPostgres,
  processListPostgres,
  serverStatusPostgres,
  serverVariablesPostgres,
} from './activity';
import { explainPostgres } from './explain';
import { currentAccountPostgres, principalsPostgres, privilegesPostgres } from './security';
import { postgresInfo } from './profiles/postgres';
import { parsePostgresUrl } from './url';

// The Postgres driver descriptor (spec 02 §7.1, WP 1.1 item 1).

export { postgresInfo };

export const postgresDescriptor: DriverDescriptor = {
  info: postgresInfo,
  parseUrl: parsePostgresUrl,
  createDialect: postgresDialectFor,
  connect: connectPostgres,
  cancel: cancelPostgres,
  capabilitiesFor: postgresCapabilitiesFor,
  explainPlan: explainPostgres,
  processList: processListPostgres,
  locks: locksPostgres,
  serverStatus: serverStatusPostgres,
  serverVariables: serverVariablesPostgres,
  principals: principalsPostgres,
  currentAccount: currentAccountPostgres,
  privileges: privilegesPostgres,
};

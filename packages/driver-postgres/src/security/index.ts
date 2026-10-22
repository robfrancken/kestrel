import type { DriverDescriptor } from '@suite/driver-api';

import { catalogOf } from '../activity';
import { currentAccount, listPrincipals } from './principals';
import { listPrivileges } from './privileges';

// The Postgres DriverDescriptor's roles and privileges members (WP 5.11 plan §2.2): catalog statements on the session
// the core passes, each reported to `opts.onStatement` for the console log. The DDL is the dialect's (security/ddl.ts).

type Descriptor = Required<Pick<DriverDescriptor, 'principals' | 'currentAccount' | 'privileges'>>;

export const principalsPostgres: Descriptor['principals'] = (session, opts) =>
  listPrincipals(catalogOf(session, opts), session.server.versionNumber);

export const currentAccountPostgres: Descriptor['currentAccount'] = (session, opts) =>
  currentAccount(catalogOf(session, opts));

export const privilegesPostgres: Descriptor['privileges'] = (session, scope, opts) =>
  listPrivileges(catalogOf(session, opts), scope);

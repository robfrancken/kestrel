import { suiteError } from '@suite/contracts';
import type { ServerInfo } from '@suite/driver-api';

// The server facts read at connect (WP 5.3 plan §2.13), from SERVERPROPERTY's ProductVersion and EngineEdition.

/** The batch that reads them, with the session's id, which cancel and the activity view use. */
export const SERVER_FACTS_SQL =
  "SELECT CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(128)), CAST(SERVERPROPERTY('EngineEdition') AS int), @@SPID";

/** EngineEdition → flavor: Azure SQL Database and Azure SQL Managed Instance; on-premises editions have none. */
const FLAVORS: Record<number, string> = { 5: 'azure-sql', 8: 'azure-sql-mi' };
/** Azure Synapse Analytics: dedicated and serverless SQL pools. */
const SYNAPSE = new Set([6, 11]);

export function serverInfoOf(facts: { productVersion: string; engineEdition: number }): ServerInfo {
  if (SYNAPSE.has(facts.engineEdition))
    throw suiteError(
      'UNSUPPORTED',
      "Azure Synapse Analytics isn't supported. Connect to SQL Server, Azure SQL Database or Azure SQL Managed " +
        'Instance.',
    );
  const [major = 0, minor = 0, build = 0] = facts.productVersion.split('.').map(Number);
  const flavor = FLAVORS[facts.engineEdition] ?? null;
  // Azure reports 12.0 whatever features it has; it is always current.
  if (flavor === null && major < 14) throw suiteError('UNSUPPORTED', 'SQL Server 2017 or later is needed.');
  return {
    version: facts.productVersion,
    versionNumber: major * 10000 + minor * 100 + Math.floor(build / 100),
    flavor,
    managed: null,
  };
}

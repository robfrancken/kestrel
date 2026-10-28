import { describe, expect, it } from 'vitest';

import { sqlserverDescriptor, sqlserverInfo } from '../src';

// WP 5.3 plan Task 4.4: the descriptor offers exactly the features it declares, as the conformance features group
// checks, and Azure SQL Database opens a session per database.

const OPTIONAL = [
  'explainPlan',
  'processList',
  'locks',
  'serverStatus',
  'serverVariables',
  'principals',
  'currentAccount',
  'privileges',
] as const;

describe('sqlserverDescriptor', () => {
  it('declares plans, and has explainPlan and no other optional method', () => {
    expect(sqlserverInfo.capabilities.features).toEqual(['explainPlan', 'explainAnalyze']);
    expect(OPTIONAL.filter((method) => sqlserverDescriptor[method] !== undefined)).toEqual(['explainPlan']);
    expect(sqlserverDescriptor.info).toBe(sqlserverInfo);
  });

  it('writes T-SQL for any server', () => {
    expect(sqlserverDescriptor.createDialect(null).sqlToolsDialect).toBe('sqlserver');
  });

  it('switches databases in a session, except on Azure SQL Database', () => {
    const server = { version: '16.0.4215.2', versionNumber: 160042, flavor: null };
    expect(sqlserverDescriptor.capabilitiesFor(server)).toEqual(sqlserverInfo.capabilities);
    expect(
      sqlserverDescriptor.capabilitiesFor({ ...server, flavor: 'azure-sql-mi' }).databaseSwitchInSession,
    ).toBe(true);
    expect(sqlserverDescriptor.capabilitiesFor({ ...server, flavor: 'azure-sql' })).toEqual({
      ...sqlserverInfo.capabilities,
      databaseSwitchInSession: false,
    });
  });
});

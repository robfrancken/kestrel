import { afterAll, beforeAll, describe } from 'vitest';

import type { ConformanceFixture } from '../types';
import { activityGroup, explainPlanGroup, featuresGroup, principalsGroup } from './admin-groups';
import { bulkTablesGroup } from './bulk-tables-group';
import { SuiteContext, type ConformanceGroup, type ConformanceOptions } from './context';
import { fetchGroup } from './fetch-group';
import {
  countGroup,
  ddlRoundTripGroup,
  filtersGroup,
  introspectionGroup,
  introspectionStatementsGroup,
  rowChangesGroup,
  structureGroup,
} from './schema-groups';
import {
  bindParametersGroup,
  cancelGroup,
  connectGroup,
  errorsGroup,
  literalsGroup,
  noticesGroup,
  nullVsEmptyGroup,
  readOnlyGroup,
  streamingGroup,
  timestampsGroup,
  transactionsGroup,
  typeSamplesGroup,
} from './session-groups';
import { socketFactoryGroup } from './socket-factory-group';

// @suite/driver-api/conformance: the shared driver conformance suite (spec 02 §7.6, 04 §3). A driver's
// test/conformance.fixture.ts supplies the data; its *.conformance.test.ts calls runConformanceSuite.

export { CONFORMANCE_CASES, CONFORMANCE_GROUPS } from './context';
export type { ConformanceCase, ConformanceGroup, ConformanceOptions } from './context';

const GROUPS: Record<ConformanceGroup, (ctx: SuiteContext) => void> = {
  connect: connectGroup,
  errors: errorsGroup,
  streaming: streamingGroup,
  cancel: cancelGroup,
  typeSamples: typeSamplesGroup,
  literals: literalsGroup,
  nullVsEmpty: nullVsEmptyGroup,
  introspection: introspectionGroup,
  bulkTables: bulkTablesGroup,
  introspectionStatements: introspectionStatementsGroup,
  ddlRoundTrip: ddlRoundTripGroup,
  filters: filtersGroup,
  count: countGroup,
  rowChanges: rowChangesGroup,
  structure: structureGroup,
  transactions: transactionsGroup,
  readOnly: readOnlyGroup,
  notices: noticesGroup,
  timestamps: timestampsGroup,
  features: featuresGroup,
  explainPlan: explainPlanGroup,
  activity: activityGroup,
  principals: principalsGroup,
  bindParameters: bindParametersGroup,
  socketFactory: socketFactoryGroup,
  fetch: fetchGroup,
};

/**
 * Registers the whole conformance suite with Vitest. It creates `options.databaseName` through the fixture, runs
 * `setupSql`, runs every group in order, and drops the database afterwards. Skipped groups appear in the report
 * with their reason.
 */
export function runConformanceSuite(fixture: ConformanceFixture, options: ConformanceOptions): void {
  const timeout = options.timeoutMs ?? 30_000;
  const ctx = new SuiteContext(fixture, options);
  describe(`driver conformance: ${fixture.engine} (${options.env.label})`, { timeout }, () => {
    beforeAll(() => ctx.setUp(), timeout * 4);
    afterAll(() => ctx.tearDown(), timeout * 4);
    for (const [name, register] of Object.entries(GROUPS) as [
      ConformanceGroup,
      (ctx: SuiteContext) => void,
    ][]) {
      const reason = options.skip?.[name];
      if (reason === undefined) describe(name, () => register(ctx));
      else describe.skip(`${name} (skipped: ${reason})`, () => register(ctx));
    }
  });
}

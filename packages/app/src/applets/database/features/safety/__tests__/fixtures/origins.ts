import type {
  EnvironmentTag,
  SafetyOrigin,
  SafetyReason,
  StatementKind,
  StatementSummary,
} from '@suite/contracts';

import type { ExecutionConfirmRequest } from '#app/shell/types';

// Test-only stand-ins for the features that will call executionConfirm (query workspace, table browser, structure
// editor, transfer, server activity): ConfirmationRequired payloads as the core's gate returns them (spec 02 §2.8).

export const ORIGINS = [
  'editor',
  'grid',
  'structure',
  'import',
  'sqlFile',
  'restore',
  'admin',
  'ai',
] as const satisfies readonly SafetyOrigin[];

export function statement(
  sql: string,
  kind: StatementKind,
  reasons: SafetyReason[] = [],
  index = 0,
): StatementSummary {
  return {
    index,
    sql,
    start: 0,
    end: sql.length,
    classification: { kind, destructive: reasons.length > 0, reasons, returnsRows: kind === 'read' },
  };
}

export function confirmation(overrides: Partial<ExecutionConfirmRequest> = {}): ExecutionConfirmRequest {
  return {
    status: 'needsConfirmation',
    token: 'token-1',
    level: 'confirmWrites',
    environment: 'staging',
    connectionName: 'staging-shop',
    statements: [statement("UPDATE orders SET status = 'paid' WHERE id = 1", 'write')],
    requireTypedName: false,
    origin: 'editor',
    ...overrides,
  };
}

/** Three statements on prod-eu, one of them destructive: the typed-name case (SAFE-2). */
export function destructiveOnProduction(
  origin: SafetyOrigin = 'editor',
  environment: EnvironmentTag = 'production',
): ExecutionConfirmRequest {
  return confirmation({
    origin,
    environment,
    level: 'confirmWrites',
    connectionName: 'prod-eu',
    requireTypedName: environment === 'production',
    statements: [
      statement('SELECT count(*) FROM orders', 'read', [], 0),
      statement('DELETE FROM orders', 'write', ['missingWhere', 'deleteAll'], 1),
      statement('DROP TABLE audit_log', 'ddl', ['drop'], 2),
    ],
  });
}

/** Ending session 4101 on prod-eu (WP 5.10): the kill's statement and the session it names. */
export function endingSession(overrides: Partial<ExecutionConfirmRequest> = {}): ExecutionConfirmRequest {
  return confirmation({
    origin: 'admin',
    environment: 'production',
    connectionName: 'prod-eu',
    requireTypedName: true,
    statements: [statement('SELECT pg_terminate_backend(4101)', 'write', ['dataLoss'])],
    process: {
      id: '4101',
      user: 'shop_app',
      database: 'shop',
      query: "UPDATE orders SET status = 'paid' WHERE id = 9001",
      queryTruncated: false,
    },
    ...overrides,
  });
}

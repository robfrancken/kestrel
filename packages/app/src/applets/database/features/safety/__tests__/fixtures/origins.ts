import type {
  ConfirmationRequired,
  EnvironmentTag,
  SafetyOrigin,
  SafetyReason,
  StatementKind,
  StatementSummary,
} from '@suite/contracts';

// Test-only stand-ins for the features that will call executionConfirm (query workspace, table browser, structure
// editor, transfer): ConfirmationRequired payloads as the core's gate returns them (spec 02 §2.8).

export const ORIGINS = [
  'editor',
  'grid',
  'structure',
  'import',
  'sqlFile',
  'restore',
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

export function confirmation(
  overrides: Partial<ConfirmationRequired> & { origin?: SafetyOrigin } = {},
): ConfirmationRequired & { origin: SafetyOrigin } {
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
): ConfirmationRequired & { origin: SafetyOrigin } {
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

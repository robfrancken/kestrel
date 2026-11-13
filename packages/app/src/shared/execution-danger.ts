import type { EnvironmentTag } from '@suite/contracts';

/**
 * How loudly a dialog warns before SQL runs (UI-33, board PatDialogs: Production): `destructive` when a statement
 * destroys data, and `danger` when one does or the connection is a production one. The one rule for the shell's
 * execution confirm and the database's own, so the two never disagree about what deserves red.
 */
export function executionDanger(request: {
  environment: EnvironmentTag;
  statements: readonly { classification: { destructive: boolean } }[];
}): { destructive: boolean; danger: boolean } {
  const destructive = request.statements.some((statement) => statement.classification.destructive);
  return { destructive, danger: destructive || request.environment === 'production' };
}

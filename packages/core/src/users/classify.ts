import type {
  PrincipalDraft,
  SafetyReason,
  SecurityCapabilities,
  SecurityOperation,
  StatementSummary,
} from '@suite/contracts';
import { classify, type SqlDialect } from '@suite/sql-tools';

import type { BuiltStatement } from './build';

// The risk of each security operation (WP 5.11 plan §2.5, Q1 (a)). The classifier calls GRANT, REVOKE and every
// account statement plain DDL, so the core sets each operation's risk itself, as it does for a kill, and only ever
// raises the classifier's answer: anything that can stop an account or an app that works now from connecting or
// working is destructive (`revokesAccess`), a drop is (`drop`, and `dataLoss` when it drops what the role owns), and
// the rest are writes. Whether an alter widens or narrows comes from the driver's attribute descriptors (K3), so the
// core never names an engine's attributes.

export interface Risk {
  destructive: boolean;
  reasons: SafetyReason[];
}

const WRITE: Risk = { destructive: false, reasons: [] };
const REVOKES_ACCESS: Risk = { destructive: true, reasons: ['revokesAccess'] };

/** Whether an alter does anything but widen: a rename, no login, a narrowed or unknown attribute, a new host or kind. */
export function narrows(
  op: Extract<SecurityOperation, { kind: 'alterPrincipal' }>,
  security: SecurityCapabilities | undefined,
): boolean {
  const { name, canLogin, attributes, host, kind } = op.patch as Partial<PrincipalDraft>;
  if ((name !== undefined && name !== op.name) || canLogin === false) return true;
  if (host !== undefined || kind !== undefined) return true;
  return Object.entries(attributes ?? {}).some(([key, value]) => {
    const spec = security?.attributes.find((attribute) => attribute.key === key);
    switch (spec?.kind) {
      case 'boolean':
        return value !== true;
      case 'integer':
        return spec.unlimited === undefined || value !== spec.unlimited;
      case 'timestamp':
        return value !== null;
      default:
        // A choice (an auth plugin) or an attribute the driver doesn't describe: assume it can lock someone out.
        return true;
    }
  });
}

export function operationRisk(op: SecurityOperation, security: SecurityCapabilities | undefined): Risk {
  switch (op.kind) {
    case 'createPrincipal':
    case 'grant':
    case 'setConfig':
      return WRITE;
    case 'grantRole':
      // A grant that sets an option to false takes it from an existing membership (Postgres 16+, review of #232).
      return op.admin === false || op.inherit === false || op.set === false ? REVOKES_ACCESS : WRITE;
    case 'alterPrincipal':
      return narrows(op, security) ? REVOKES_ACCESS : WRITE;
    case 'setPassword':
    case 'revoke':
    case 'revokeRole':
      return REVOKES_ACCESS;
    case 'dropPrincipal':
      return { destructive: true, reasons: op.dropOwned ? ['drop', 'dataLoss'] : ['drop'] };
  }
}

/** One summary per statement, over its display text, with its operation's risk on top of the classifier's. */
export function securitySummaries(
  statements: readonly BuiltStatement[],
  ops: readonly SecurityOperation[],
  dialect: SqlDialect,
  security: SecurityCapabilities | undefined,
): StatementSummary[] {
  return statements.map((statement, index) => {
    const classified = classify(statement.display, dialect);
    const op = ops[statement.operation];
    const risk = op ? operationRisk(op, security) : REVOKES_ACCESS;
    return {
      index,
      sql: statement.display,
      start: 0,
      end: statement.display.length,
      classification: {
        ...classified,
        kind: classified.kind === 'read' ? 'ddl' : classified.kind,
        destructive: classified.destructive || risk.destructive,
        reasons: [...new Set([...classified.reasons, ...risk.reasons])],
      },
    };
  });
}

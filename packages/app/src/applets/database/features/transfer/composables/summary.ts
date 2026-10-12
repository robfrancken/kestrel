import type { StatementKind, StatementSummary } from '@suite/contracts';

// What a confirmation covers, counted: "3 statements: 1 DDL, 2 WRITE; 1 destructive".

type T = (key: string, params?: Record<string, unknown>) => string;

const ORDER: StatementKind[] = ['read', 'write', 'ddl', 'transaction', 'session', 'unknown'];

export function summarizeStatements(statements: readonly StatementSummary[], t: T): string {
  const counts = ORDER.flatMap((kind) => {
    const count = statements.filter((s) => s.classification.kind === kind).length;
    return count > 0 ? [`${count} ${t(`transfer.kind.${kind}`)}`] : [];
  });
  const destructive = statements.filter((s) => s.classification.destructive).length;
  const parts = [t('transfer.summary.statements', { count: statements.length, kinds: counts.join(', ') })];
  if (destructive > 0) parts.push(t('transfer.summary.destructive', { count: destructive }));
  return parts.join(' ');
}

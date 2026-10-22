import { createHash } from 'node:crypto';

import { suiteError, type ConfirmationRequired, type SecurityOperation } from '@suite/contracts';

import type { ConnectionRuntime } from '#core/runtime/connection-runtime';
import { runScript } from '#core/runtime/table/statements';
import { buildSecurity } from './build';
import { securitySummaries } from './classify';
import { targetDatabase } from './database';
import { readCurrentAccount, requireSecurityDdl, type UsersDeps } from './methods';
import { checkOwnAccount, ownAccountWarnings } from './own';
import { passwordsOf, redactedError, redactSecrets } from './redact';

// users.preview and users.apply (WP 5.11 plan §2.4–§2.7). Both build the dialect's statements and refuse changes that
// would lock the connection's own account out. Apply then gates the statements' display text under origin `admin`,
// with each operation's risk (classify.ts) and a digest of the operations, passwords included, bound to the token;
// that digest is only ever an input of the token's MAC. It runs the real SQL on a job session of its own, opened as
// every session is (credentials, startup SQL), with the SQL written by that session's dialect so its literals read as
// that session reads them (MySQL's NO_BACKSLASH_ESCAPES). Console entries show display text and redacted errors; the
// error it rejects with is redacted too. Nothing here logs, stores or records history.

export interface SecurityPreview {
  statements: { display: string; operation: number }[];
  warnings: string[];
  transactional: boolean;
}

export type SecurityApplied = { status: 'done'; executed: number } | ConfirmationRequired;

/** Batches being applied now, by connection and job session: a second apply of one would share its session. */
const applying = new Set<string>();

const inProgress = () =>
  suiteError('INVALID_INPUT', 'These changes are being applied already.', {
    hint: 'Wait for them to finish.',
    data: { reason: 'inProgress' },
  });

/** JSON with every object's keys sorted, so equal operations give equal text whatever their key order. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_, inner: unknown) =>
    inner !== null && typeof inner === 'object' && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : inner,
  );
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** The operations with every password replaced by '', for what may be seen (the job session's key). */
function masked(ops: readonly SecurityOperation[]): SecurityOperation[] {
  return ops.map((op) => {
    if (op.kind === 'setPassword') return { ...op, password: '' };
    if (op.kind === 'createPrincipal' && op.principal.password !== undefined)
      return { ...op, principal: { ...op.principal, password: '' } };
    return op;
  });
}

/** Whether the batch reassigns or drops what a role owns: the schema may have changed. */
const touchesObjects = (ops: readonly SecurityOperation[]): boolean =>
  ops.some((op) => op.kind === 'dropPrincipal' && (op.reassignTo !== undefined || op.dropOwned === true));

/** The checks preview and apply share: the driver writes the DDL, one database, and not the own account. */
async function checked(
  deps: UsersDeps,
  runtime: ConnectionRuntime,
  ops: readonly SecurityOperation[],
  signal: AbortSignal,
) {
  requireSecurityDdl(runtime);
  const database = targetDatabase(ops, runtime);
  const { principal: current } = await readCurrentAccount(deps, runtime, signal);
  const security = runtime.capabilities?.security;
  checkOwnAccount(ops, current, security);
  return { database, current, security };
}

export async function previewSecurity(
  deps: UsersDeps,
  params: { connectionId: string; operations: SecurityOperation[] },
  signal: AbortSignal,
): Promise<SecurityPreview> {
  const { connectionId, operations } = params;
  const runtime = deps.connections.ready(connectionId);
  const { current, security } = await checked(deps, runtime, operations, signal);
  const built = buildSecurity(runtime.dialect(), operations);
  const passwords = passwordsOf(operations);
  return {
    statements: built.statements.map(({ display, operation }) => ({ display, operation })),
    warnings: [...built.warnings, ...ownAccountWarnings(operations, current, security)].map((warning) =>
      redactSecrets(warning, passwords),
    ),
    transactional: runtime.capabilities?.transactionalDdl === true,
  };
}

export async function applySecurity(
  deps: UsersDeps,
  params: { connectionId: string; operations: SecurityOperation[]; confirmationToken?: string },
  signal: AbortSignal,
): Promise<SecurityApplied> {
  const { connectionId, operations } = params;
  const runtime = deps.connections.ready(connectionId);
  // The job session's key names the batch without its passwords: console entries show it.
  const sessionKey = `job:users:${sha256(canonical(masked(operations))).slice(0, 24)}` as const;
  const running = `${connectionId}\u0000${sessionKey}`;
  if (applying.has(running)) throw inProgress();
  applying.add(running);
  const passwords = passwordsOf(operations);
  try {
    const { database, security } = await checked(deps, runtime, operations, signal);
    const session = await deps.connections.session(connectionId, sessionKey, { database });
    const dialect = session.dialect();
    const built = buildSecurity(dialect, operations);
    if (built.statements.length === 0) return { status: 'done', executed: 0 };
    const gate = await deps.safety.check({
      connectionId,
      sessionKey,
      statements: securitySummaries(built.statements, operations, dialect.sqlToolsDialect, security),
      origin: 'admin',
      // A purpose of its own, so no other path's token redeems this one (review of #232).
      purpose: 'usersApply',
      // The token covers the real operations, passwords included: confirming one password never sets another.
      paramsDigest: sha256(canonical(operations)),
      ...(params.confirmationToken === undefined ? {} : { confirmationToken: params.confirmationToken }),
    });
    if ('status' in gate) return gate;
    const redact = (message: string): string => redactSecrets(message, passwords);
    try {
      const executed = await runScript(
        session,
        built.statements.map(({ sql, display }) => ({ sql, shown: { sql: display, redact } })),
        { transactional: runtime.capabilities?.transactionalDdl === true, origin: 'admin', signal },
      );
      return { status: 'done', executed };
    } catch (error) {
      throw redactedError(error, passwords);
    } finally {
      if (touchesObjects(operations)) {
        // Owners changed, and DROP OWNED drops objects.
        deps.connections.invalidate(connectionId);
        deps.events.broadcast('schema.invalidated', { connectionId, database, schema: null, ref: null });
      }
    }
  } finally {
    applying.delete(running);
    await deps.connections.closeSession(connectionId, sessionKey, 'rollback').catch(() => undefined);
  }
}

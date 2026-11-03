import {
  toSuiteError,
  type DriverFeature,
  type KillMode,
  type ServerProcess,
  type SuiteError,
} from '@suite/contracts';

import { errorText } from '#app/shared/error-text';
import { visibleControls } from '#app/shared/controls';
import type { FeatureContext } from '#app/shell/types';

// The row actions of the Sessions view (WP 5.10 plan §2.9): copy a session's statement, open it in a query tab, plan
// it there (explain.running, then query.newTab with the plan), and cancel its query or end the session through the
// core's gate and the safety feature's confirmation. Every outcome the user should know of is a toast.

/** What a row of the Sessions view can do. */
export type RowAction = 'copy' | 'open' | 'explain' | 'cancelQuery' | 'endSession';

/**
 * Why a row action can't run for a session, as a locale key for its tooltip; null when it can. The core refuses the
 * same kills (own sessions, read-only), so this only saves the user a round trip.
 */
export function whyNot(
  action: RowAction,
  process: ServerProcess,
  on: { features: readonly DriverFeature[]; readOnly: boolean },
): string | null {
  switch (action) {
    case 'copy':
    case 'open':
      return process.query === null ? 'serverActivity.why.noQuery' : null;
    case 'explain':
      if (!on.features.includes('explainPlan')) return 'serverActivity.why.noPlan';
      if (process.query === null) return 'serverActivity.why.noQuery';
      return process.queryTruncated ? 'serverActivity.why.cut' : null;
    case 'cancelQuery':
    case 'endSession':
      if (!on.features.includes('killProcess')) return 'serverActivity.why.noKill';
      if (process.own) return 'serverActivity.why.own';
      return on.readOnly ? 'serverActivity.why.readOnly' : null;
  }
}

export type ActionContext = Pick<
  FeatureContext,
  'core' | 'services' | 'toasts' | 'i18n' | 'commands' | 'platform' | 'dialogs'
>;

const reasonOf = (error: SuiteError): unknown => error.data?.['reason'];

/** The privilege a refused kill names, as the engine names it. */
function privilegeOf(error: SuiteError): string {
  const privilege = error.data?.['privilege'];
  return typeof privilege === 'string' ? privilege : '';
}

/** Copies the statement as the server gave it. */
export async function copyQuery(ctx: ActionContext, process: ServerProcess): Promise<void> {
  if (process.query === null) return;
  await ctx.platform.clipboard.writeText(process.query);
  ctx.toasts.show({ kind: 'success', title: ctx.i18n.t('serverActivity.copied') });
}

/** A query tab holding the statement, on the session's database. */
export async function openInQueryTab(
  ctx: ActionContext,
  connectionId: string,
  process: ServerProcess,
): Promise<void> {
  if (process.query === null) return;
  await ctx.commands.execute('query.newTab', {
    connectionId,
    sql: process.query,
    database: process.database,
  });
  if (process.queryTruncated)
    ctx.toasts.show({ kind: 'warning', title: ctx.i18n.t('serverActivity.openedPart') });
}

/** The statement's plan, made by the core (never run), shown in a new query tab beside the statement. */
export async function explainProcess(
  ctx: ActionContext,
  connectionId: string,
  process: ServerProcess,
): Promise<void> {
  if (process.query === null) return;
  try {
    const { plan } = await ctx.core.explain.running({ connectionId, processId: process.id });
    await ctx.commands.execute('query.newTab', {
      connectionId,
      sql: process.query,
      database: process.database,
      plan,
    });
  } catch (cause) {
    const error = toSuiteError(cause);
    const reason = reasonOf(error);
    const title =
      reason === 'oneStatement'
        ? 'serverActivity.explain.oneStatement'
        : reason === 'nothingRunning'
          ? 'serverActivity.explain.nothingRunning'
          : reason === 'processGone'
            ? 'serverActivity.kill.gone'
            : 'serverActivity.explain.failed';
    ctx.toasts.show({ kind: 'error', title: ctx.i18n.t(title), description: errorText(error, ctx.i18n) });
  }
}

/** The sessions a kill is asking about or running for, by connection and process id. */
const killing = new Set<string>();

/**
 * Cancels the session's query or ends it. The core decides whether to ask; the safety feature's dialog asks, naming
 * the session, with the button saying what happens. Stopping another account's statement is asked here first, at
 * every safety level: the core skips its own question at the lower ones. `done` and `failed` both mean the list is
 * out of date.
 */
export async function killSession(
  ctx: ActionContext,
  args: { connectionId: string; process: ServerProcess; mode: KillMode },
): Promise<'done' | 'cancelled' | 'failed'> {
  // One kill per session at a time: a second press while the first is asking would queue another question, and once
  // confirmed it could stop the session's next statement.
  const key = `${args.connectionId}\u0000${args.process.id}`;
  if (killing.has(key)) return 'cancelled';
  killing.add(key);
  try {
    return await kill(ctx, args);
  } finally {
    killing.delete(key);
  }
}

async function kill(
  ctx: ActionContext,
  args: { connectionId: string; process: ServerProcess; mode: KillMode },
): Promise<'done' | 'cancelled' | 'failed'> {
  const { connectionId, process, mode } = args;
  const params = { connectionId, processId: process.id, mode };
  if (mode === 'query') {
    const stop = await ctx.dialogs.confirm({
      title: ctx.i18n.t('serverActivity.kill.confirmQuery.title'),
      message: ctx.i18n.t('serverActivity.kill.confirmQuery.message', {
        // Another session wrote these: bidi and control characters shown as escapes, as in the detail pane.
        id: visibleControls(process.id),
        user:
          process.user === null
            ? ctx.i18n.t('serverActivity.kill.confirmQuery.someone')
            : visibleControls(process.user),
      }),
      confirmLabel: ctx.i18n.t('serverActivity.kill.confirmQuery.confirm'),
      destructive: true,
    });
    if (!stop) return 'cancelled';
  }
  try {
    let answer = await ctx.core.activity.kill(params);
    if (answer.status === 'needsConfirmation') {
      const confirmed = await ctx.services.get('executionConfirm').confirm({
        ...answer,
        origin: 'admin',
        note: ctx.i18n.t(
          mode === 'query' ? 'serverActivity.kill.noteQuery' : 'serverActivity.kill.noteConnection',
        ),
        action: ctx.i18n.t(
          mode === 'query' ? 'serverActivity.action.cancelQuery' : 'serverActivity.action.endSession',
        ),
      });
      if (!confirmed) return 'cancelled';
      answer = await ctx.core.activity.kill({ ...params, confirmationToken: answer.token });
      if (answer.status === 'needsConfirmation') return 'cancelled';
    }
    ctx.toasts.show({
      kind: 'success',
      title: ctx.i18n.t(
        mode === 'query' ? 'serverActivity.kill.doneQuery' : 'serverActivity.kill.doneConnection',
        {
          id: process.id,
        },
      ),
    });
    return 'done';
  } catch (cause) {
    const error = toSuiteError(cause);
    const reason = reasonOf(error);
    if (reason === 'processGone' || reason === 'notListed') {
      ctx.toasts.show({
        kind: 'info',
        title: ctx.i18n.t(
          reason === 'processGone' ? 'serverActivity.kill.gone' : 'serverActivity.kill.notListed',
        ),
      });
      return 'failed';
    }
    const title =
      reason === 'missingPrivilege'
        ? ctx.i18n.t('serverActivity.kill.privilege', { privilege: privilegeOf(error) })
        : reason === 'ownSession'
          ? ctx.i18n.t('serverActivity.kill.own')
          : error.code === 'READ_ONLY_VIOLATION'
            ? ctx.i18n.t('serverActivity.kill.readOnly')
            : ctx.i18n.t('serverActivity.kill.failed');
    ctx.toasts.show({ kind: 'error', title, description: errorText(error, ctx.i18n) });
    return 'failed';
  }
}

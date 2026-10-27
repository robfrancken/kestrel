import type { CodeInlineReason } from '@suite/contracts';
import { Crosshair, Telescope } from '@lucide/vue';

import type { CommandDefinition, FeatureContext, HandoffArgs } from '#app/shell/types';
import type { QueryTabs } from '../stores/query-tabs';
import { seedFromBindings } from '../params/seed';
import { markerAt } from './error-markers';
import type { HandoffNote, QueryTab } from './tab-controller';

// Hand-offs #1 and #2 into the query tab (suite principles §5.3, catalogue rows 1–2; query-lens design amendments 3
// and 5): another applet, or a link, hands over a statement and the connection it belongs to. Both commands open a
// pre-filled query tab and stop there: nothing runs on arrival (suite SP5). Only the user's Show plan explains, through
// query.run and its safety gate like any statement from the editor. The shell has already checked the arguments
// against the catalogue's envelope, and the connection is the envelope's targetId (F4's convention).
//
// Capture design §7 and query-lens §4.7 (13.20f): database.openSqlWithPlan does the whole composition, so Explain from
// the code applet and from the request inspector can't drift. It opens the connection, has the core fill the values in
// through that connection's dialect (code.queries.inline, the core's one inliner), and opens the tab with that
// statement, whose plan Show plan then shows. When the values can't be filled in, the tab keeps the placeholders and
// the banner says why. It never runs the statement.

type Binding = string | number | boolean | null;

export type OpenSqlWithPlanArgs = HandoffArgs<{ sql: string; bindings: Binding[]; mode: 'plan' }>;
export type OpenSqlAtErrorArgs = HandoffArgs<{
  sql: string;
  bindings: Binding[];
  /** Where the statement failed, in editor coordinates, when the sender knows. */
  position: { offset: number; line: number; column: number } | null;
}>;

export interface HandoffCommandDeps {
  feature(): FeatureContext | null;
  tabs(): QueryTabs | null;
  /** Opens a query tab with this SQL on this connection (the feature's openQueryTab); resolves the tab id. */
  openTab(ctx: FeatureContext, tabs: QueryTabs, args: { sql: string; connectionId: string }): Promise<string>;
}

/** Opens the connection as the connections feature does (its prompts, its errors); false when the user cancelled. */
async function openConnection(ctx: FeatureContext, connectionId: string): Promise<boolean> {
  if (!ctx.commands.exists('connections.open')) return true;
  return (await ctx.commands.execute('connections.open', { connectionId })) !== false;
}

/** The statement with its values filled in, or as it came and why not. */
interface Filled {
  sql: string;
  filled: number;
  reason?: CodeInlineReason;
}

/**
 * A plan's statement with its values filled in by the core's inliner on the open connection. Nothing to fill keeps the
 * statement; a refusal keeps it with the core's reason; a failed call (the connection gone) keeps it without one.
 */
async function fillIn(
  ctx: FeatureContext,
  connectionId: string,
  payload: { sql: string; bindings: Binding[] },
): Promise<Filled> {
  const { sql, bindings } = payload;
  if (bindings.length === 0) return { sql, filled: 0 };
  try {
    const result = await ctx.core.code.queries.inline({ connectionId, sql, bindings });
    return result.inlined
      ? { sql: result.sql, filled: bindings.length }
      : { sql, filled: 0, reason: result.reason };
  } catch {
    return { sql, filled: 0 };
  }
}

/** Opens the hand-off's tab and gives it its banner; null when nothing opened. */
async function open(
  deps: HandoffCommandDeps,
  args: HandoffArgs<{ sql: string; bindings: Binding[] }>,
  note: (tab: QueryTab, filled: Filled) => HandoffNote,
  fill: boolean,
): Promise<string | null> {
  const ctx = deps.feature();
  const tabs = deps.tabs();
  if (!ctx || !tabs) return null;
  const connectionId = args.targetId;
  if (connectionId === undefined) {
    ctx.toasts.show({ kind: 'error', title: ctx.i18n.t('query.handoff.noConnection') });
    return null;
  }
  // A cancelled secret or host-key prompt stops here, without a toast (query-lens design §4.5).
  if (!(await openConnection(ctx, connectionId))) return null;
  const filled: Filled = fill
    ? await fillIn(ctx, connectionId, args.payload)
    : { sql: args.payload.sql, filled: 0 };
  const tabId = await deps.openTab(ctx, tabs, { sql: filled.sql, connectionId });
  const tab = tabs.get(tabId);
  if (tab) {
    const shown = note(tab, filled);
    // Values not filled into the SQL, for exactly its bare `?`, prefill the values dialog (WP 5.13, Q8): Run asks
    // for them, prefilled.
    const seeded =
      filled.filled > 0 ? null : seedFromBindings(tab.params.find(filled.sql), args.payload.bindings);
    if (seeded) tab.params.memory.seed(seeded);
    tab.handoff.value = seeded ? { ...shown, unfilled: 0, seeded: args.payload.bindings.length } : shown;
  }
  return tabId;
}

/** The banner's text for the failing statement, which its marker carries too. */
export const atErrorText = (marked: boolean): string =>
  marked ? 'query.handoff.atErrorMarked' : 'query.handoff.atError';

/** The banner's ×. */
export function closeHandoff(tab: QueryTab): void {
  tab.handoff.value = null;
}

/**
 * Show plan: WP 5.9's visual plan of the tab's statement, asked for without ANALYZE in so many words, as ANALYZE runs
 * the statement. It falls back to the text EXPLAIN without the driver feature. Closes the banner first, so it runs once.
 */
export async function showPlan(tab: QueryTab): Promise<void> {
  closeHandoff(tab);
  await tab.deps.ctx.commands.execute('query.explainVisual', { tabId: tab.id, analyze: false });
}

/** database.openSqlWithPlan and database.openSqlAtError. Not in the palette: they need their arguments. */
export function handoffCommands(deps: HandoffCommandDeps): CommandDefinition<unknown>[] {
  return [
    {
      id: 'database.openSqlWithPlan',
      title: 'query.command.openSqlWithPlan',
      category: 'query.category',
      icon: Telescope,
      palette: false,
      // No link kinds: the Project overview has no SQL to hand over. A link names its environment, and the shell takes
      // the connection from the catalogue's target.
      handoff: { kinds: [], describe: (_payload, t) => t('query.handoff.describe.plan') },
      run: (args) =>
        open(
          deps,
          args as OpenSqlWithPlanArgs,
          (_tab, filled) => ({
            mode: 'plan',
            unfilled: filled.filled > 0 ? 0 : (args as OpenSqlWithPlanArgs).payload.bindings.length,
            marked: false,
            ...(filled.filled > 0 ? { filled: filled.filled } : {}),
            ...(filled.reason === undefined ? {} : { reason: filled.reason }),
          }),
          true,
        ),
    },
    {
      id: 'database.openSqlAtError',
      title: 'query.command.openSqlAtError',
      category: 'query.category',
      icon: Crosshair,
      palette: false,
      handoff: { kinds: [], describe: (_payload, t) => t('query.handoff.describe.atError') },
      run: (args) => {
        const { payload } = args as OpenSqlAtErrorArgs;
        return open(
          deps,
          args as OpenSqlAtErrorArgs,
          (tab) => {
            const ctx = tab.deps.ctx;
            const offset = payload.position?.offset;
            const marker =
              offset === undefined ? null : markerAt(tab.text.value, offset, ctx.i18n.t(atErrorText(true)));
            if (marker) tab.setOutsideMarkers([marker]);
            return { mode: 'atError', unfilled: payload.bindings.length, marked: marker !== null };
          },
          false,
        );
      },
    },
  ];
}

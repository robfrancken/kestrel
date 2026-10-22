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

/** Opens the hand-off's tab and gives it its banner; null when nothing opened. */
async function open(
  deps: HandoffCommandDeps,
  args: HandoffArgs<{ sql: string; bindings: Binding[] }>,
  note: (tab: QueryTab) => HandoffNote,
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
  const tabId = await deps.openTab(ctx, tabs, { sql: args.payload.sql, connectionId });
  const tab = tabs.get(tabId);
  if (tab) {
    // Bindings for exactly the SQL's bare `?` prefill the values dialog (WP 5.13, Q8): Run asks for them, prefilled.
    const seeded = seedFromBindings(tab.params.find(args.payload.sql), args.payload.bindings);
    if (seeded) tab.params.memory.seed(seeded);
    const shown = note(tab);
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
        open(deps, args as OpenSqlWithPlanArgs, () => ({
          mode: 'plan',
          unfilled: (args as OpenSqlWithPlanArgs).payload.bindings.length,
          marked: false,
        })),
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
        return open(deps, args as OpenSqlAtErrorArgs, (tab) => {
          const ctx = tab.deps.ctx;
          const offset = payload.position?.offset;
          const marker =
            offset === undefined ? null : markerAt(tab.text.value, offset, ctx.i18n.t(atErrorText(true)));
          if (marker) tab.setOutsideMarkers([marker]);
          return { mode: 'atError', unfilled: payload.bindings.length, marked: marker !== null };
        });
      },
    },
  ];
}

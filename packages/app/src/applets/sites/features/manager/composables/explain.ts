import type { CapturedQuery, ConnectionConfig, ResolvedEnvironment, Site } from '@suite/contracts';

import { chooseConnection, type ConnectionChoice } from '#app/shared/connection-pick/choose';
import { linkConnection, settleChoice, type SettleContext } from '#app/shared/connection-pick/picker';
import { runHandoff } from './commands';
import { manager, tryCore } from './context';
import { explainHandoff, EXPLAIN_COMMAND } from './handoffs';

// Explain in the database applet from the request inspector (capture design §8.4, 13.20e): a captured query goes to
// database.openSqlWithPlan, which opens a tab with its plan and runs nothing, on the connection linked to the site's
// environment, else one the user picks among the saved ones that fit (the shared connection picker). The values go as
// captured, inside the app: the database applet fills them in.

type Query = Pick<CapturedQuery, 'sql' | 'bindings' | 'driver' | 'database'>;

/** What placing a query on a connection takes: the saved connections and the site's environment with its links. */
export interface ExplainContext {
  connections: readonly ConnectionConfig[];
  place: ResolvedEnvironment | null;
}

/** The context for a site's queries; null while the database applet isn't there to take them. */
export async function explainContext(site: Site): Promise<ExplainContext | null> {
  const { commands, core } = manager();
  if (!commands.exists(EXPLAIN_COMMAND)) return null;
  const place =
    site.projectId === null || site.environmentKey === null
      ? Promise.resolve(null)
      : core.projects
          .resolve({ projectId: site.projectId, environmentKey: site.environmentKey })
          .catch(() => null);
  const [{ connections }, resolved] = await Promise.all([core.connections.list(), place]);
  return { connections, place: resolved };
}

/** How a query finds its connection; null hides Explain: no engine runs its driver, or no saved connection fits. */
export function explainChoice(context: ExplainContext, query: Query): ConnectionChoice | null {
  const choice = chooseConnection({
    driver: query.driver,
    database: query.database,
    links: context.place?.links ?? null,
    connections: context.connections,
    environmentTag: context.place?.environment.tag ?? null,
  });
  return choice.kind === 'hidden' || (choice.kind === 'picker' && choice.options.length === 0)
    ? null
    : choice;
}

/** Explain: the connection settled (asking through `ask` when it takes a choice), then the hand-off. */
export async function explainInDatabase(
  site: Site,
  context: ExplainContext,
  query: Query,
  ask: SettleContext['ask'],
): Promise<void> {
  const choice = explainChoice(context, query);
  if (choice === null) return;
  const connectionId = await settleChoice(choice, {
    driver: query.driver,
    place: context.place,
    ask,
    link: async (id, place) =>
      (await tryCore('sites.requests.explain.linkError', async () => {
        await linkConnection(manager().core, place, id);
        return true;
      })) === true,
  });
  if (connectionId !== null) await runHandoff(explainHandoff(site, connectionId, query));
}

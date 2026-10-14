import type { FeatureContext } from '../../../shell/types';
import { useConnectionsStore } from '../../../shell/stores/connections';
import { useServersStore } from '../stores/servers';

// The link kinds the overview can link and create (suite integration §3.4, §5.3). Servers are the suite's own; a
// Database connection needs the database applet, which registers a hand-off for it. Kinds other applets add get
// their pickers when those applets' specs define how to list their targets.

export interface LinkKind {
  applet: string;
  kind: string;
  /** i18n key. */
  label: string;
  /** What can be linked: id and name. */
  candidates(): { id: string; name: string }[];
  /** Starts creating one; `linkTo` is the environment a new Server joins. */
  create(linkTo: { projectId: string; environmentKey: string }): void;
}

export function linkKinds(
  ctx: FeatureContext,
  openServerForm: (linkTo: { projectId: string; environmentKey: string }) => void,
  leaveOverview: () => void,
): LinkKind[] {
  const kinds: LinkKind[] = [];
  if (ctx.commands.handoffsFor({ applet: 'database', kind: 'connection' }).length > 0)
    kinds.push({
      applet: 'database',
      kind: 'connection',
      label: 'projects.kind.connection',
      candidates: () => useConnectionsStore().connections.map((c) => ({ id: c.id, name: c.name })),
      create: () => {
        leaveOverview();
        void ctx.commands.execute('connections.new').catch(() => undefined);
      },
    });
  kinds.push({
    applet: 'shared',
    kind: 'server',
    label: 'projects.kind.server',
    candidates: () => useServersStore().servers.map((s) => ({ id: s.id, name: s.name })),
    create: openServerForm,
  });
  return kinds;
}

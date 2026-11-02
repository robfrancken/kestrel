import type { ObjectKind, ObjectRef } from '@suite/contracts';
import { ListTree } from '@lucide/vue';

import { useConnectionsStore } from '#app/shell/stores/connections';
import { defineFeature, type FeatureContext, type MenuContext } from '#app/shell/types';
import { dialectOf } from '#app/shared/dialect';
import { ICONS } from '#app/shared/icons';
import { objectNames } from './composables/clipboard';
import { useExplorerStore } from './stores/explorer';

// The schema sidebar (WP 2.1, spec NAV-1, NAV-3, NAV-4, NAV-5): the object tree, the database switcher, the schema
// filter, object context menus and the DDL viewer. Other features' object actions arrive through `objectContext`
// menu contributions and command ids, never imports.

/** Kinds the DDL viewer shows (spec NAV-4). */
export const DDL_KINDS = new Set<ObjectKind>([
  'table',
  'partition',
  'view',
  'materializedView',
  'foreignTable',
  'function',
  'procedure',
  'trigger',
  'sequence',
  'type',
]);

const CONTAINERS = new Set<ObjectKind>(['database', 'schema']);

const context = (): FeatureContext => {
  const shell = useExplorerStore().context();
  if (!shell) throw new Error('The explorer feature is not set up');
  return shell;
};

const targetRef = (ctx: MenuContext): ObjectRef | undefined => ctx.target?.ref;
const isObject = (ctx: MenuContext): boolean => {
  const ref = targetRef(ctx);
  return ref !== undefined && !CONTAINERS.has(ref.kind);
};

async function copy(ref: ObjectRef, which: 'name' | 'qualified' | 'quoted'): Promise<void> {
  const connections = useConnectionsStore();
  const caps = connections.infos[ref.connectionId]?.capabilities;
  const qualifier = caps?.schemas ? 'schema' : caps?.multipleDatabases ? 'database' : null;
  const names = objectNames(ref, dialectOf(connections.byId(ref.connectionId)?.engine), qualifier);
  await context().platform.clipboard.writeText(names[which]);
}

const copyCommand = (id: string, which: 'name' | 'qualified' | 'quoted') => ({
  id: `explorer.${id}`,
  title: `explorer.command.${id}`,
  category: 'explorer.category',
  palette: false,
  run: (args: unknown) => copy((args as { ref: ObjectRef }).ref, which),
});

export default defineFeature({
  id: 'explorer',
  tabTypes: [
    {
      type: 'ddl',
      component: () => import('./components/DdlTab.vue'),
      icon: ICONS.ddl,
      title: (tab) => (tab.payload as { ref?: ObjectRef } | null)?.ref?.name ?? tab.title,
      titleIsName: (tab) => (tab.payload as { ref?: ObjectRef } | null)?.ref?.name !== undefined,
    },
  ],
  panels: [
    {
      id: 'explorer.tree',
      location: 'sidebar',
      title: 'explorer.panel.title',
      icon: ListTree,
      // First in the sidebar (spec WP 2.1 item 1).
      order: -100,
      component: () => import('./components/ExplorerPanel.vue'),
    },
  ],
  commands: [
    {
      id: 'explorer.switchDatabase',
      title: 'explorer.command.switchDatabase',
      category: 'explorer.category',
      // Mod+K is the command palette's and Mod+Shift+K the SQL editor's delete-line (design-language design §7 item 6).
      keybinding: { key: 'Mod+Shift+O' },
      when: (ctx) => ctx['connection.capabilities']?.multipleDatabases === true,
      run: () => useExplorerStore().openSwitcher(),
    },
    {
      id: 'explorer.refresh',
      title: 'explorer.command.refresh',
      category: 'explorer.category',
      when: (ctx) => ctx['connection.state'] === 'ready',
      // `database` and `schema` narrow the refresh (the context menu passes them); the contract's form is
      // `{ connectionId? }`.
      run: async (args) => {
        const { connectionId, database, schema } = (args ?? {}) as {
          connectionId?: string;
          database?: string | null;
          schema?: string | null;
        };
        const id = connectionId ?? useExplorerStore().connectionId;
        if (!id) return;
        await context().core.schema.refresh({
          connectionId: id,
          ...(database === undefined ? {} : { database }),
          ...(schema === undefined ? {} : { schema }),
        });
      },
    },
    {
      id: 'explorer.reveal',
      title: 'explorer.command.reveal',
      category: 'explorer.category',
      palette: false,
      run: (args) => useExplorerStore().reveal((args as { ref: ObjectRef }).ref),
    },
    {
      id: 'explorer.showDdl',
      title: 'explorer.command.showDdl',
      category: 'explorer.category',
      palette: false,
      run: (args) => {
        const { ref } = args as { ref: ObjectRef };
        const tabs = context().tabs;
        const same = (other: unknown): boolean => JSON.stringify(other) === JSON.stringify(ref);
        const existing = tabs.find(
          (t) => t.type === 'ddl' && same((t.payload as { ref?: unknown } | null)?.ref),
        );
        // One DDL tab per object: showing it again brings that tab back.
        const tab = {
          type: 'ddl',
          title: ref.name,
          connectionId: ref.connectionId,
          pinned: false,
          payload: { ref },
        };
        return existing ? tabs.open({ ...tab, id: existing.id }, { replaceId: existing.id }) : tabs.open(tab);
      },
    },
    copyCommand('copyName', 'name'),
    copyCommand('copyQualifiedName', 'qualified'),
    copyCommand('copyQuotedName', 'quoted'),
  ],
  menus: [
    {
      menu: 'objectContext',
      command: 'explorer.showDdl',
      group: '2-definition',
      order: 1,
      args: (ctx) => ({ ref: targetRef(ctx) }),
      when: (ctx) => DDL_KINDS.has(targetRef(ctx)?.kind ?? 'database'),
    },
    ...(['copyName', 'copyQualifiedName', 'copyQuotedName'] as const).map((id, order) => ({
      menu: 'objectContext' as const,
      command: `explorer.${id}`,
      group: '8-copy',
      order,
      args: (ctx: MenuContext) => ({ ref: targetRef(ctx) }),
      when: (ctx: MenuContext) => targetRef(ctx) !== undefined,
    })),
    {
      menu: 'objectContext',
      command: 'explorer.refresh',
      group: '9-explorer',
      order: 1,
      args: (ctx) => {
        const ref = targetRef(ctx);
        return ref ? { connectionId: ref.connectionId, database: ref.database, schema: ref.schema } : {};
      },
      when: (ctx) => targetRef(ctx) !== undefined,
    },
    {
      menu: 'objectContext',
      command: 'explorer.reveal',
      group: '9-explorer',
      order: 2,
      args: (ctx) => ({ ref: targetRef(ctx) }),
      when: isObject,
    },
  ],
  setup(ctx) {
    return useExplorerStore().bind(ctx);
  },
});

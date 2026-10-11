import type { ObjectRef } from '@suite/contracts';
import { Grid2x2Plus, TableProperties } from '@lucide/vue';

import { defineFeature, type ContextKeys, type FeatureContext, type TabOf } from '../../../../shell/types';
import { useConnectionsStore } from '../../../../shell/stores/connections';
import { useStagedStore } from './stores/staged';
import { sameObject, type StructurePayload } from './types';

// The structure editor (WP 2.4): view and change table structure through forms, previewed as exact SQL first.

let feature: FeatureContext | null = null;

function openStructure(ctx: FeatureContext, ref: ObjectRef): string {
  const existing = ctx.tabs.find(
    (tab) =>
      tab.type === 'structure' &&
      (tab.payload as StructurePayload).mode === 'edit' &&
      sameObject((tab.payload as { ref: ObjectRef }).ref, ref),
  );
  if (existing) return ctx.tabs.open(existing, { replaceId: existing.id, activate: true });
  const payload: StructurePayload = { mode: 'edit', ref };
  return ctx.tabs.open(
    { type: 'structure', title: ref.name, connectionId: ref.connectionId, pinned: false, payload },
    { activate: true },
  );
}

/** Where a command without arguments acts: the active connection's current database and schema. */
function activeLocation(): { connectionId: string; database: string | null; schema: string | null } | null {
  const info = useConnectionsStore().activeInfo;
  if (!info) return null;
  return { connectionId: info.connectionId, database: info.currentDatabase, schema: info.currentSchema };
}

function openCreateTable(
  ctx: FeatureContext,
  args: { database?: string | null; schema?: string | null },
): string | undefined {
  const here = activeLocation();
  if (!here) return undefined;
  const payload: StructurePayload = {
    mode: 'create',
    connectionId: here.connectionId,
    database: args.database === undefined ? here.database : args.database,
    schema: args.schema === undefined ? here.schema : args.schema,
  };
  return ctx.tabs.open(
    {
      type: 'structure',
      title: ctx.i18n.t('structure.tab.newTable'),
      connectionId: here.connectionId,
      pinned: false,
      payload,
    },
    { activate: true },
  );
}

const connected = (ctx: ContextKeys): boolean => ctx['connection.id'] !== null;

export default defineFeature({
  id: 'structure',
  tabTypes: [
    {
      type: 'structure',
      component: () => import('./components/StructureTab.vue'),
      icon: TableProperties,
      title: (tab: TabOf<StructurePayload>) =>
        tab.payload.mode === 'edit' ? tab.payload.ref.name : tab.title,
      // Staged changes are lost on close: ask first.
      canClose: async (tab: TabOf<StructurePayload>) => {
        if (!feature || !useStagedStore().dirty(tab.id)) return true;
        const { i18n } = feature;
        return feature.dialogs.confirm({
          title: i18n.t('structure.close.title', { name: tab.title }),
          message: i18n.t('structure.close.message'),
          confirmLabel: i18n.t('structure.close.confirm'),
          destructive: true,
        });
      },
      onClose: (tab: TabOf<StructurePayload>) => useStagedStore().dispose(tab.id),
    },
  ],
  commands: [
    {
      id: 'structure.open',
      title: 'structure.command.open',
      category: 'structure.category',
      icon: TableProperties,
      palette: false,
      run: (args: { ref: ObjectRef }) => (feature ? openStructure(feature, args.ref) : undefined),
    },
    {
      id: 'structure.createTable',
      title: 'structure.command.createTable',
      category: 'structure.category',
      icon: Grid2x2Plus,
      when: connected,
      run: (args: { database?: string | null; schema?: string | null } | undefined) =>
        feature ? openCreateTable(feature, args ?? {}) : undefined,
    },
  ],
  setup(ctx) {
    feature = ctx;
    return () => {
      feature = null;
    };
  },
});

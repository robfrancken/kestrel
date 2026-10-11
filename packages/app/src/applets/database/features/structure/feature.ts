import type { ObjectRef } from '@suite/contracts';
import { TableProperties } from '@lucide/vue';

import { defineFeature, type FeatureContext, type TabOf } from '../../../../shell/types';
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
  ],
  setup(ctx) {
    feature = ctx;
    return () => {
      feature = null;
    };
  },
});

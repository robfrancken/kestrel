import { Search } from '@lucide/vue';
import { defineAsyncComponent, shallowRef, watch, type ShallowRef } from 'vue';

import { useWorkspaceStore } from '../../../../shell/stores/workspace';
import { defineFeature, type FeatureContext } from '../../../../shell/types';
import { createHost, type Host } from './composables/host';
import { recordRecent, refOfPayload } from './composables/recent';

// Open Anything (WP 2.1 items 8 and 9, spec NAV-2): Mod+P searches objects, saved queries, connections and recent
// objects; `>` hands over to the shell's command palette. Every action goes through command ids.

export interface PaletteState {
  open: ShallowRef<boolean>;
  query: ShallowRef<string>;
}

/** The running app's feature context, palette state and host; commands run outside components. */
let session: { ctx: FeatureContext; state: PaletteState; host: Host } | null = null;

/** Loaded with the first Mod+P, not with the app. */
const OpenAnything = defineAsyncComponent(() => import('./components/OpenAnything.vue'));

function show(args: unknown): void {
  if (!session) return;
  const query = (args as { query?: unknown } | undefined)?.query;
  session.host.ensure();
  session.state.query.value = typeof query === 'string' ? query : '';
  session.state.open.value = true;
}

export default defineFeature({
  id: 'open-anything',
  commands: [
    {
      id: 'openAnything.show',
      title: 'openAnything.command.show',
      category: 'openAnything.category',
      icon: Search,
      keybinding: { key: 'Mod+P' },
      run: (args) => show(args),
    },
  ],
  setup(ctx) {
    const state: PaletteState = { open: shallowRef(false), query: shallowRef('') };
    const current = { ctx, state, host: createHost(ctx, OpenAnything, { state }) };
    session = current;
    // A tab that shows an object counts as opening it (recent objects).
    const workspace = useWorkspaceStore();
    const stop = watch(
      () => workspace.activeTab?.payload,
      (payload) => {
        const ref = refOfPayload(payload);
        if (ref) void recordRecent(ctx.core, ref).catch(() => undefined);
      },
    );
    return () => {
      stop();
      current.host.dispose();
      if (session === current) session = null;
    };
  },
});

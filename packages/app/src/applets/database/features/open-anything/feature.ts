import { Search } from '@lucide/vue';
import { defineAsyncComponent, shallowRef, watch } from 'vue';

import { useWorkspaceStore } from '../../../../shell/stores/workspace';
import { defineFeature, type FeatureContext } from '../../../../shell/types';
import { createHost, type Host } from './composables/host';
import { recordRecent, refOfPayload } from './composables/recent';
import { createTypeahead, type Typeahead, type TypeaheadTarget } from './composables/typeahead';

// Open Anything (WP 2.1 items 8 and 9, spec NAV-2): Mod+P searches objects, saved queries, connections and recent
// objects; `>` hands over to the shell's command palette. Every action goes through command ids.

export type PaletteState = TypeaheadTarget;

/** The running app's feature context, palette state, host and typeahead; commands run outside components. */
let session: { ctx: FeatureContext; state: PaletteState; host: Host; typeahead: Typeahead } | null = null;

/** Loaded with the first Mod+P, not with the app. */
const OpenAnything = defineAsyncComponent(() => import('./components/OpenAnything.vue'));

/**
 * The palette verb "open <name>" (suite principles §5.4) carries the window's Project environment: it searches that
 * environment's connection. When the window shows another, the environment's one opens first; with several linked (or
 * none), the connections hand-off lets the user choose, and nothing is searched.
 */
async function onEnvironmentConnection(args: unknown): Promise<boolean> {
  const { projectId, environmentKey } = (args ?? {}) as { projectId?: unknown; environmentKey?: unknown };
  if (!session || typeof projectId !== 'string' || typeof environmentKey !== 'string') return true;
  const { ctx } = session;
  const workspace = useWorkspaceStore();
  const { links } = await ctx.core.projects.resolve({ projectId, environmentKey });
  const linked = links
    .filter((l) => l.applet === 'database' && l.kind === 'connection')
    .map((l) => l.targetId);
  if (workspace.activeConnectionId !== null && linked.includes(workspace.activeConnectionId)) return true;
  const [only] = linked;
  const envelope = { projectId, environmentKey, payload: {} };
  await ctx.commands.execute(
    'database.openEnvironmentConnection',
    linked.length === 1 && only !== undefined ? { ...envelope, targetId: only } : envelope,
  );
  return linked.length === 1 && workspace.activeConnectionId === only;
}

async function showFor(args: unknown): Promise<void> {
  if (await onEnvironmentConnection(args)) show(args);
}

function show(args: unknown): void {
  if (!session) return;
  const query = (args as { query?: unknown } | undefined)?.query;
  session.host.ensure();
  session.state.query.value = typeof query === 'string' ? query : '';
  session.state.enter.value = null;
  session.state.open.value = true;
  session.typeahead.start();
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
      // "open users" in the palette (suite principles §5.4) searches for users.
      verb: {
        phrase: 'openAnything.verb.open',
        needs: { applet: 'database', kind: 'connection' },
        argument: { placeholder: 'openAnything.verb.name' },
      },
      run: (args) => showFor(args),
    },
  ],
  setup(ctx) {
    const state: PaletteState = {
      open: shallowRef(false),
      query: shallowRef(''),
      focused: shallowRef(false),
      enter: shallowRef(null),
    };
    const current = {
      ctx,
      state,
      host: createHost(ctx, OpenAnything, { state }),
      typeahead: createTypeahead(state),
    };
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
      current.typeahead.stop();
      current.host.dispose();
      if (session === current) session = null;
    };
  },
});

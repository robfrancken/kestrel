import type { ObjectRef } from '@suite/contracts';
import {
  ClipboardCopy,
  FileDown,
  Fullscreen,
  LayoutGrid,
  Minimize2,
  Network,
  Search,
  Table2,
  Waypoints,
  Wrench,
  ZoomIn,
  ZoomOut,
} from '@lucide/vue';

import { visibleControls } from '#app/shared/controls';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { plain, useWorkspaceStore } from '#app/shell/stores/workspace';
import { defineFeature, type ContextKeys, type FeatureContext, type MenuContext } from '#app/shell/types';
import type { DiagramSession } from './composables/session';
import { copyImage, copyMermaid, saveDiagram } from './export/save';
import type { DiagramTable } from './model/model';
import type { RelatedDepth } from './model/related';
import { useErDiagramStore } from './stores/diagram';
import { ER_DIAGRAM_TAB, type ErDiagramPayload } from './types';
import { ZOOM_STEP } from './view/viewport';

// ER diagrams (WP 5.8): a schema's tables, columns and foreign keys as a diagram, laid out automatically, in the
// connection's tab set. One tab per scope. "Show diagram" on a schema node (or a database node of an engine without
// schemas) and "Show related tables" on a table node open it; tables open in the table browser and the structure
// editor through their commands, never by importing those features.

let feature: FeatureContext | null = null;

const onTab = (c: ContextKeys) => c['tab.type'] === ER_DIAGRAM_TAB;
const connected = (c: ContextKeys) => c['connection.id'] !== null;
const hasSchemas = (connectionId: string): boolean =>
  useConnectionsStore().infos[connectionId]?.capabilities.schemas ?? false;

export interface OpenDiagramArgs {
  /** A schema, a database (an engine without schemas) or a table; none: the active connection's current scope. */
  ref?: ObjectRef;
  depth?: RelatedDepth;
}

/** The active ER diagram tab's session. */
function activeSession(): DiagramSession | null {
  const tab = feature?.tabs.active();
  return tab?.type === ER_DIAGRAM_TAB ? useErDiagramStore().get(tab.id) : null;
}

/** The table the active tab's keyboard is on. */
function focusedTable(): { session: DiagramSession; table: DiagramTable } | null {
  const session = activeSession();
  const key = session?.focused.value;
  const table = key ? session?.model.value?.tables.find((t) => t.key === key) : undefined;
  return session && table ? { session, table } : null;
}

/** What a ref opens: its scope, and the table to start from in related mode. */
function targetOf(
  args: OpenDiagramArgs,
  connectionId: string,
): { database: string | null; schema: string | null; start: string | null } {
  const { ref } = args;
  if (ref?.kind === 'schema') return { database: ref.database, schema: ref.name, start: null };
  if (ref?.kind === 'database') return { database: ref.name, schema: null, start: null };
  if (ref?.kind === 'table') return { database: ref.database, schema: ref.schema, start: ref.name };
  const info = useConnectionsStore().infos[connectionId];
  return { database: info?.currentDatabase ?? null, schema: info?.currentSchema ?? null, start: null };
}

/** Opens (or focuses) the tab of the ref's scope, in related mode for a table. */
export async function openDiagram(ctx: FeatureContext, args: OpenDiagramArgs = {}): Promise<string | null> {
  const workspace = useWorkspaceStore();
  const connectionId = args.ref?.connectionId ?? workspace.activeConnectionId;
  if (!connectionId) return null;
  if (workspace.activeConnectionId !== connectionId) workspace.setActiveConnection(connectionId);
  const { database, schema, start } = targetOf(args, connectionId);
  const existing = ctx.tabs.find((tab) => {
    const p = tab.payload as ErDiagramPayload | undefined;
    return (
      tab.type === ER_DIAGRAM_TAB &&
      tab.connectionId === connectionId &&
      p?.database === database &&
      p.schema === schema
    );
  });
  const previous = existing?.payload as ErDiagramPayload | undefined;
  const depth = args.depth ?? previous?.depth ?? 1;
  const payload: ErDiagramPayload = {
    database,
    schema,
    mode: start === null ? (args.ref ? 'schema' : (previous?.mode ?? 'schema')) : 'related',
    start: start ?? (args.ref ? null : (previous?.start ?? null)),
    depth,
    compact: previous?.compact ?? false,
  };
  if (existing) {
    const id = ctx.tabs.open(
      { ...existing, payload: plain(payload) },
      { replaceId: existing.id, activate: true },
    );
    const session = useErDiagramStore().get(existing.id);
    if (
      session &&
      (previous?.mode !== payload.mode || previous.start !== payload.start || previous.depth !== depth)
    )
      await (payload.mode === 'related' && payload.start !== null
        ? session.showRelated(payload.start, depth)
        : session.showSchema());
    return id;
  }
  const scope = visibleControls(schema ?? database ?? '');
  return ctx.tabs.open(
    {
      type: ER_DIAGRAM_TAB,
      title: ctx.i18n.t('erDiagram.tab.title', { scope }),
      connectionId,
      pinned: false,
      payload: plain(payload),
    },
    { activate: true },
  );
}

/** `{ whole: true }` exports the whole diagram; otherwise the view. */
interface ExportArgs {
  whole?: boolean;
}

function exportAs(format: 'svg' | 'png' | 'mmd', args: unknown): Promise<boolean> | undefined {
  const session = activeSession();
  return session && feature
    ? saveDiagram(feature, session, format, (args as ExportArgs | undefined)?.whole ?? false)
    : undefined;
}

/** A command on the active tab. */
const onSession = (
  id: string,
  title: string,
  icon: typeof Network,
  action: (s: DiagramSession) => unknown,
) => ({
  id,
  title,
  category: 'erDiagram.category',
  icon,
  when: onTab,
  run: () => {
    const session = activeSession();
    return session ? action(session) : undefined;
  },
});

/** A command on the focused table. */
const onTable = (id: string, title: string, icon: typeof Network, target: string) => ({
  id,
  title,
  category: 'erDiagram.category',
  icon,
  when: onTab,
  run: () => {
    const found = focusedTable();
    if (!found || !feature?.commands.exists(target)) return undefined;
    return feature.commands.execute(target, { ref: plain(found.table.ref) });
  },
});

export default defineFeature({
  id: 'er-diagram',
  tabTypes: [
    {
      type: ER_DIAGRAM_TAB,
      component: () => import('./components/ErDiagramTab.vue'),
      icon: Network,
      // The app's own words around the schema's name, so in the interface language (WP 5.22).
      title: (tab) => {
        const { schema, database } = tab.payload as ErDiagramPayload;
        return (
          feature?.i18n.t('erDiagram.tab.title', { scope: visibleControls(schema ?? database ?? '') }) ??
          tab.title
        );
      },
      onClose: (tab) => useErDiagramStore().dispose(tab.id),
    },
  ],
  commands: [
    {
      id: 'erDiagram.open',
      title: 'erDiagram.command.open',
      category: 'erDiagram.category',
      icon: Network,
      when: connected,
      run: (args) => openDiagram(feature as FeatureContext, args ?? {}),
    },
    {
      ...onSession('erDiagram.find', 'erDiagram.command.find', Search, (s) => s.focusSearch()),
      keybinding: { key: 'Mod+F' },
    },
    onSession('erDiagram.fit', 'erDiagram.command.fit', Fullscreen, (s) => s.view?.fit()),
    onSession('erDiagram.zoomIn', 'erDiagram.command.zoomIn', ZoomIn, (s) => s.view?.zoomBy(ZOOM_STEP)),
    onSession('erDiagram.zoomOut', 'erDiagram.command.zoomOut', ZoomOut, (s) =>
      s.view?.zoomBy(1 / ZOOM_STEP),
    ),
    onSession('erDiagram.actualSize', 'erDiagram.command.actualSize', ZoomIn, (s) => s.view?.actualSize()),
    {
      ...onSession('erDiagram.showRelated', 'erDiagram.command.showRelated', Waypoints, () => undefined),
      run: () => {
        const found = focusedTable();
        if (!found || !feature) return undefined;
        const { session, table } = found;
        const p = session.payload.value;
        // A table of another scope (a stub) opens that scope's diagram.
        const here = table.ref.database === p.database && table.ref.schema === p.schema && !table.stub;
        return here ? session.showRelated(table.ref.name) : openDiagram(feature, { ref: plain(table.ref) });
      },
    },
    onSession('erDiagram.showSchema', 'erDiagram.command.showSchema', LayoutGrid, (s) => s.showSchema()),
    onSession('erDiagram.toggleCompact', 'erDiagram.command.toggleCompact', Minimize2, (s) =>
      s.setCompact(!s.payload.value.compact),
    ),
    onSession('erDiagram.relayout', 'erDiagram.command.relayout', LayoutGrid, (s) => s.relayout()),
    {
      ...onSession('erDiagram.exportSvg', 'erDiagram.command.exportSvg', FileDown, () => undefined),
      run: (args) => exportAs('svg', args),
    },
    {
      ...onSession('erDiagram.exportPng', 'erDiagram.command.exportPng', FileDown, () => undefined),
      run: (args) => exportAs('png', args),
    },
    {
      ...onSession('erDiagram.exportMermaid', 'erDiagram.command.exportMermaid', FileDown, () => undefined),
      run: () => exportAs('mmd', { whole: true }),
    },
    {
      ...onSession('erDiagram.copyImage', 'erDiagram.command.copyImage', ClipboardCopy, () => undefined),
      run: (args) => {
        const session = activeSession();
        return session && feature
          ? copyImage(feature, session, (args as ExportArgs | undefined)?.whole ?? false)
          : undefined;
      },
    },
    onSession('erDiagram.copyMermaid', 'erDiagram.command.copyMermaid', ClipboardCopy, (s) =>
      feature ? copyMermaid(feature, s) : undefined,
    ),
    onTable('erDiagram.openData', 'erDiagram.command.openData', Table2, 'tableBrowser.open'),
    onTable('erDiagram.openStructure', 'erDiagram.command.openStructure', Wrench, 'structure.open'),
  ],
  menus: [
    {
      menu: 'objectContext',
      command: 'erDiagram.open',
      title: 'erDiagram.menu.showDiagram',
      args: (ctx: MenuContext) => ({ ref: ctx.target?.ref }),
      when: (ctx: MenuContext) => {
        const ref = ctx.target?.ref;
        return ref?.kind === 'schema' || (ref?.kind === 'database' && !hasSchemas(ref.connectionId));
      },
      group: '5-diagram',
      order: 1,
    },
    {
      menu: 'objectContext',
      command: 'erDiagram.open',
      title: 'erDiagram.menu.showRelated',
      args: (ctx: MenuContext) => ({ ref: ctx.target?.ref }),
      when: (ctx: MenuContext) => ctx.target?.ref?.kind === 'table',
      group: '5-diagram',
      order: 2,
    },
  ],
  setup(ctx) {
    feature = ctx;
    return () => {
      feature = null;
    };
  },
});

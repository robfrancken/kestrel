import { toSuiteError, type ObjectRef, type SuiteError, type TableStructure } from '@suite/contracts';
import { markRaw, shallowRef, type ShallowRef } from 'vue';

import { useConnectionsStore } from '#app/shell/stores/connections';
import { plain } from '#app/shell/stores/workspace';
import type { FeatureContext } from '#app/shell/types';
import { runLayout, type LayoutRunner } from '../layout/runner';
import { buildModel, type DiagramModel } from '../model/model';
import { loadRelated, type RelatedDepth } from '../model/related';
import { nodeSize } from '../model/sizes';
import { DIAGRAM_MAX_TABLES, type ErDiagramPayload } from '../types';
import type { Rect } from '../view/viewport';
import { layoutKey, parsePositions, positionsValue, type Positions } from './positions';

// One ER diagram tab's diagram (WP 5.8 plan §2.2, §2.6). The whole scope: count its tables (schema.objects, cached),
// stop at an empty scope or one past DIAGRAM_MAX_TABLES (the picker), else read them all with one schema.tables.
// Related mode: walk the start table's keys with schema.table, hop by hop. Then build the model, lay it out (a worker,
// or the main thread), and put back the tables the user moved in this scope (uiState). A load the next one replaces,
// or the tab closes, is aborted. A schema change says so and reloads nothing by itself.

export type DiagramStatus =
  'counting' | 'reading' | 'layingOut' | 'ready' | 'empty' | 'tooMany' | 'failed' | 'cancelled';

/** What the diagram shows has a catch: the answer was cut, the walk stopped at the cap, or there are no keys. */
export type DiagramNotice = 'truncated' | 'limited' | 'noKeys';

export interface DiagramLayout {
  /** Each table's box, by table key. */
  boxes: ReadonlyMap<string, Rect>;
  /** Around every box. */
  bounds: Rect;
  runner: LayoutRunner;
}

/** What the canvas offers the commands, while it is mounted. */
export interface DiagramView {
  fit(): void;
  zoomBy(factor: number): void;
  actualSize(): void;
  /** Brings the table into view and focuses the canvas on it. */
  reveal(key: string): void;
  /** The part of the diagram on screen, in its own coordinates (what "Export the view" draws). */
  area(): Rect;
}

export interface DiagramSession {
  readonly connectionId: string;
  readonly status: ShallowRef<DiagramStatus>;
  readonly model: ShallowRef<DiagramModel | null>;
  readonly layout: ShallowRef<DiagramLayout | null>;
  readonly notice: ShallowRef<DiagramNotice | null>;
  readonly changed: ShallowRef<boolean>;
  readonly error: ShallowRef<SuiteError | null>;
  /** The scope's tables, once counted (whole-schema mode). */
  readonly count: ShallowRef<number>;
  /** The table the keyboard is on. */
  readonly focused: ShallowRef<string | null>;
  /** The canvas's zoom, for the toolbar. */
  readonly zoom: ShallowRef<number>;
  readonly payload: ShallowRef<ErDiagramPayload>;
  /** The mounted canvas, for the commands; null while it isn't. */
  readonly view: DiagramView | null;
  hasSchemas(): boolean;
  /** Puts the keyboard on a table (null: none). */
  focus(key: string | null): void;
  /** The canvas offers its view while mounted, and withdraws it. */
  attachView(view: DiagramView | null): void;
  /** The table list offers to focus its search while mounted, and withdraws it. */
  attachSearch(focus: (() => void) | null): void;
  /** Focuses this diagram's table search (Find), when its list is mounted. */
  focusSearch(): void;
  setZoom(k: number): void;
  load(): Promise<void>;
  cancel(): void;
  showRelated(start: string, depth?: RelatedDepth): Promise<void>;
  showSchema(): Promise<void>;
  setDepth(depth: RelatedDepth): Promise<void>;
  setCompact(compact: boolean): void;
  move(key: string, x: number, y: number): void;
  relayout(): Promise<void>;
  dispose(): void;
}

type SessionContext = Pick<FeatureContext, 'core' | 'tabs' | 'toasts' | 'i18n'>;

/** A move is saved this long after the last one. */
const SAVE_DELAY_MS = 500;

function boundsOf(boxes: ReadonlyMap<string, Rect>): Rect {
  if (boxes.size === 0) return { x: 0, y: 0, width: 0, height: 0 };
  const all = [...boxes.values()];
  const x = Math.min(...all.map((b) => b.x));
  const y = Math.min(...all.map((b) => b.y));
  return {
    x,
    y,
    width: Math.max(...all.map((b) => b.x + b.width)) - x,
    height: Math.max(...all.map((b) => b.y + b.height)) - y,
  };
}

const isCancelled = (error: unknown): boolean => toSuiteError(error).code === 'CANCELLED';

export function createSession(
  ctx: SessionContext,
  tab: { id: string; connectionId: string; payload: ErDiagramPayload },
  deps: { layout?: typeof runLayout } = {},
): DiagramSession {
  const layoutWith = deps.layout ?? runLayout;
  const { connectionId } = tab;
  const status = shallowRef<DiagramStatus>('counting');
  const model = shallowRef<DiagramModel | null>(null);
  const layout = shallowRef<DiagramLayout | null>(null);
  const notice = shallowRef<DiagramNotice | null>(null);
  const changed = shallowRef(false);
  const error = shallowRef<SuiteError | null>(null);
  const count = shallowRef(0);
  const focused = shallowRef<string | null>(null);
  const zoom = shallowRef(1);
  const payload = shallowRef<ErDiagramPayload>(tab.payload);
  /** The tables the user moved, in whole-schema mode: what is saved. */
  let moved: Positions = new Map();
  let controller: AbortController | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;

  const hasSchemas = (): boolean => useConnectionsStore().infos[connectionId]?.capabilities.schemas ?? false;
  const key = () => layoutKey(connectionId, payload.value.database, payload.value.schema);

  function update(patch: Partial<ErDiagramPayload>): void {
    payload.value = { ...payload.value, ...patch };
    ctx.tabs.update(tab.id, { payload: plain(payload.value) });
  }

  function save(): void {
    if (saveTimer !== null) clearTimeout(saveTimer);
    saveTimer = null;
    const current = model.value;
    if (payload.value.mode !== 'schema' || !current) return;
    const value = positionsValue(moved, new Set(current.tables.map((t) => t.key)));
    void ctx.core.uiState.set({ key: key(), value }).catch(() => undefined);
  }

  function scheduleSave(): void {
    if (saveTimer !== null) clearTimeout(saveTimer);
    saveTimer = setTimeout(save, SAVE_DELAY_MS);
  }

  /** Lays the model out, then puts the saved tables where the user left them. */
  async function place(built: DiagramModel, saved: Positions, signal: AbortSignal): Promise<DiagramLayout> {
    const compact = payload.value.compact;
    const sizes = built.tables.map((t) => nodeSize(t, compact));
    const index = new Map(built.tables.map((t, i) => [t.key, i]));
    const edges = built.edges.flatMap((e) => {
      const from = index.get(e.to.key);
      const to = index.get(e.from.key);
      return from === undefined || to === undefined ? [] : [{ from, to }];
    });
    const result = await layoutWith({ nodes: sizes.map((s, id) => ({ id, ...s })), edges }, signal);
    const boxes = new Map<string, Rect>(
      built.tables.map((t, i) => {
        const at = saved.get(t.key) ?? result.positions[i] ?? { x: 0, y: 0 };
        const size = sizes[i] ?? { width: 0, height: 0 };
        return [t.key, { x: at.x, y: at.y, ...size }];
      }),
    );
    return markRaw({ boxes, bounds: boundsOf(boxes), runner: result.runner });
  }

  async function read(signal: AbortSignal, hasKeys: boolean): Promise<TableStructure[] | null> {
    const p = payload.value;
    const scope = { connectionId, database: p.database, schema: p.schema };
    if (p.mode === 'related' && p.start !== null) {
      status.value = 'reading';
      const start: ObjectRef = { ...scope, name: p.start, kind: 'table' };
      const source = {
        table: (ref: ObjectRef, s: AbortSignal) => ctx.core.schema.table({ ref }, { signal: s }),
      };
      const related = await loadRelated(source, start, {
        depth: p.depth,
        limit: DIAGRAM_MAX_TABLES,
        hasSchemas: hasKeys,
        signal,
      });
      if (related.limited) notice.value = 'limited';
      return related.structures;
    }
    status.value = 'counting';
    const nodes = await ctx.core.schema.objects({ ...scope, kinds: ['table'] }, { signal });
    count.value = nodes.length;
    if (nodes.length === 0 || nodes.length > DIAGRAM_MAX_TABLES) {
      status.value = nodes.length === 0 ? 'empty' : 'tooMany';
      return null;
    }
    status.value = 'reading';
    const answer = await ctx.core.schema.tables(scope, { signal });
    if (answer.truncated) notice.value = 'truncated';
    return answer.items;
  }

  async function load(): Promise<void> {
    controller?.abort();
    const mine = new AbortController();
    controller = mine;
    const { signal } = mine;
    const current = () => controller === mine && !signal.aborted;
    error.value = null;
    notice.value = null;
    changed.value = false;
    model.value = null;
    layout.value = null;
    try {
      const schemas = hasSchemas();
      const structures = await read(signal, schemas);
      if (!current() || structures === null) return;
      const p = payload.value;
      const built = markRaw(
        buildModel(structures, { connectionId, database: p.database, schema: p.schema }, schemas),
      );
      if (notice.value === null && built.edges.length === 0 && built.tables.length > 1)
        notice.value = 'noKeys';
      status.value = 'layingOut';
      const saved =
        p.mode === 'schema'
          ? parsePositions((await ctx.core.uiState.get({ key: key() }, { signal })).value)
          : new Map<string, never>();
      if (!current()) return;
      const placed = await place(built, saved, signal);
      if (!current()) return;
      moved = new Map([...saved].filter(([k]) => placed.boxes.has(k)));
      model.value = built;
      layout.value = placed;
      if (focused.value !== null && !placed.boxes.has(focused.value)) focused.value = null;
      status.value = 'ready';
    } catch (cause) {
      if (controller !== mine) return;
      if (signal.aborted || isCancelled(cause)) {
        status.value = 'cancelled';
        return;
      }
      error.value = toSuiteError(cause);
      status.value = 'failed';
    }
  }

  function setBoxes(boxes: Map<string, Rect>): void {
    const current = layout.value;
    if (current) layout.value = markRaw({ ...current, boxes, bounds: boundsOf(boxes) });
  }

  // A schema.invalidated for this scope (or the whole connection or database) marks the diagram out of date.
  const off = ctx.core.on('schema.invalidated', (event) => {
    const p = payload.value;
    if (event.connectionId !== connectionId) return;
    if (event.database !== null && p.database !== null && event.database !== p.database) return;
    if (event.schema !== null && p.schema !== null && event.schema !== p.schema) return;
    if (status.value === 'ready' || status.value === 'empty' || status.value === 'tooMany')
      changed.value = true;
  });

  let view: DiagramView | null = null;
  let search: (() => void) | null = null;

  const session: DiagramSession = {
    connectionId,
    status,
    model,
    layout,
    notice,
    changed,
    error,
    count,
    focused,
    zoom,
    payload,
    get view() {
      return view;
    },
    hasSchemas,
    load,

    focus(key) {
      focused.value = key;
    },

    attachView(next) {
      view = next;
    },

    attachSearch(focus) {
      search = focus;
    },

    focusSearch() {
      search?.();
    },

    setZoom(k) {
      zoom.value = k;
    },

    cancel() {
      controller?.abort();
      if (status.value !== 'ready') status.value = 'cancelled';
    },

    async showRelated(start, depth = payload.value.depth) {
      if (payload.value.mode === 'schema') save();
      update({ mode: 'related', start, depth });
      focused.value = null;
      await load();
    },

    async showSchema() {
      update({ mode: 'schema', start: null });
      await load();
    },

    async setDepth(depth) {
      update({ depth });
      if (payload.value.mode === 'related') await load();
    },

    setCompact(compact) {
      update({ compact });
      const current = model.value;
      const placed = layout.value;
      if (!current || !placed) return;
      // Smaller nodes in the same places: nothing jumps. Re-layout packs them tighter.
      setBoxes(
        new Map(
          current.tables.map((t) => {
            const box = placed.boxes.get(t.key) ?? { x: 0, y: 0, width: 0, height: 0 };
            return [t.key, { x: box.x, y: box.y, ...nodeSize(t, compact) }];
          }),
        ),
      );
    },

    move(tableKey, x, y) {
      const placed = layout.value;
      const box = placed?.boxes.get(tableKey);
      if (!placed || !box) return;
      setBoxes(new Map(placed.boxes).set(tableKey, { ...box, x, y }));
      if (payload.value.mode !== 'schema') return;
      moved.set(tableKey, { x, y });
      scheduleSave();
    },

    async relayout() {
      const current = model.value;
      const before = layout.value;
      if (!current || !before) return;
      const kept = moved;
      moved = new Map();
      save();
      const mine = new AbortController();
      controller = mine;
      try {
        const placed = await place(current, new Map(), mine.signal);
        if (controller !== mine) return;
        layout.value = placed;
      } catch (cause) {
        if (!isCancelled(cause)) error.value = toSuiteError(cause);
        return;
      }
      ctx.toasts.show({
        kind: 'info',
        title: ctx.i18n.t('erDiagram.relayout.done'),
        action: {
          label: ctx.i18n.t('erDiagram.relayout.undo'),
          run: () => {
            moved = kept;
            layout.value = before;
            save();
          },
        },
      });
    },

    dispose() {
      controller?.abort();
      controller = null;
      // A move made just before the tab closed is still saved.
      if (saveTimer !== null) save();
      off();
      view = null;
    },
  };
  return session;
}

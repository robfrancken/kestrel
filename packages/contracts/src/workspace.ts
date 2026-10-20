import { z } from 'zod';

import { AppletIdSchema } from './applets';
import { ActiveProjectSchema, type ActiveProject } from './projects';

// Spec 02 §2.10. Each applet has its own part of a window's state. UI-state keys are namespaced by feature, e.g. `tableBrowser.columns:<connectionId>:<db>.<schema>.<table>`.

export interface TabState {
  id: string;
  type: string; // registered tab type, e.g. 'query', 'table', 'structure', 'ddl'
  title: string;
  connectionId: string | null;
  pinned: boolean;
  payload: unknown; // JSON, defined by the tab type
}

export interface ConnectionTabs {
  connectionId: string;
  tabs: TabState[];
  activeTabId: string | null;
  database: string | null;
  schema: string | null;
  // WP 4.1 for WP 5.14 (split editors): absent = one group holding `tabs`, the v1 layout. Each tab is in exactly one
  // group, and every group's tabs are in `tabs`. With groups, the active group's `activeTabId` is the tab in front;
  // `activeTabId` above mirrors it for v1 readers, and the group's wins when they differ.
  groups?: { root: EditorSplit; activeGroupId: string };
}

/**
 * Editor groups side by side or stacked: at most EDITOR_GROUPS_MAX groups with unique ids, nested at most
 * EDITOR_SPLIT_DEPTH_MAX, a size per child. A group's `activeTabId` is one of its own `tabIds`, or null.
 */
export type EditorSplit =
  | { kind: 'group'; id: string; tabIds: string[]; activeTabId: string | null }
  | { kind: 'split'; direction: 'row' | 'column'; sizes: number[]; children: EditorSplit[] }; // sizes: fractions

export const EDITOR_GROUPS_MAX = 4;
export const EDITOR_SPLIT_DEPTH_MAX = 3;
export const EDITOR_ID_MAX_LENGTH = 64;

export interface PanelLayout {
  sidebarWidth: number;
  rightPanel: { open: boolean; width: number; view: string | null };
  bottomPanel: { open: boolean; height: number; view: string | null };
}

/** The database applet's part of a window (grandfathered as a named field). */
export interface DatabaseWorkspace {
  activeConnectionId: string | null;
  connections: ConnectionTabs[];
  layout: PanelLayout;
}

/** Any later applet's part of a window. `data` is JSON defined in that applet's contracts. */
export interface AppletWorkspace {
  layout: PanelLayout;
  data: unknown;
}

export interface WorkspaceState {
  windowId: string;
  activeApplet: string; // applet id; 'database' until another applet exists
  database: DatabaseWorkspace;
  applets: Record<string, AppletWorkspace>; // keyed by applet id; parts for ids this version doesn't know are kept
  activeProject: ActiveProject | null; // suite integration design §4.5; absent in windows saved before Projects
}

export interface Draft {
  tabId: string;
  content: string;
  cursor: number;
  selection: { from: number; to: number } | null;
  updatedAt: string;
}

export const TabStateSchema = z.object({
  id: z.string(),
  type: z.string(),
  title: z.string(),
  connectionId: z.string().nullable(),
  pinned: z.boolean(),
  payload: z.unknown(),
});

const editorId = z.string().min(1).max(EDITOR_ID_MAX_LENGTH);

const EditorGroupSchema = z
  .object({
    kind: z.literal('group'),
    id: editorId,
    tabIds: z.array(editorId),
    activeTabId: editorId.nullable(),
  })
  .refine((group) => group.activeTabId === null || group.tabIds.includes(group.activeTabId), {
    message: "A group's active tab must be one of its tabs",
    path: ['activeTabId'],
  });

/** A split whose children nest at most `levels` more deep: built, not lazy, so a deep tree is an issue, not a crash. */
function splitSchema(levels: number): z.ZodType<EditorSplit> {
  if (levels === 0) return EditorGroupSchema;
  return z.union([
    EditorGroupSchema,
    z.object({
      kind: z.literal('split'),
      direction: z.enum(['row', 'column']),
      sizes: z.array(z.number().positive()).max(EDITOR_GROUPS_MAX),
      children: z
        .array(splitSchema(levels - 1))
        .min(2)
        .max(EDITOR_GROUPS_MAX),
    }),
  ]);
}

export const EditorSplitSchema: z.ZodType<EditorSplit> = splitSchema(EDITOR_SPLIT_DEPTH_MAX);

type EditorGroup = Extract<EditorSplit, { kind: 'group' }>;

/** The groups of a split, and whether every split has a size per child. */
function groupsOf(split: EditorSplit): { groups: EditorGroup[]; sized: boolean } {
  if (split.kind === 'group') return { groups: [split], sized: true };
  const inner = split.children.map(groupsOf);
  return {
    groups: inner.flatMap((i) => i.groups),
    sized: split.sizes.length === split.children.length && inner.every((i) => i.sized),
  };
}

export const ConnectionTabsSchema = z
  .object({
    connectionId: z.string(),
    tabs: z.array(TabStateSchema),
    activeTabId: z.string().nullable(),
    database: z.string().nullable(),
    schema: z.string().nullable(),
    groups: z.object({ root: EditorSplitSchema, activeGroupId: editorId }).optional(),
  })
  .superRefine(({ tabs, groups }, ctx) => {
    if (!groups) return;
    const issue = (message: string) => ctx.addIssue({ code: 'custom', path: ['groups'], message });
    // The schema has already bounded the depth, so this walk is short.
    const { groups: list, sized } = groupsOf(groups.root);
    if (!sized) issue('A split needs one size per child');
    if (list.length > EDITOR_GROUPS_MAX) issue(`At most ${EDITOR_GROUPS_MAX} editor groups`);
    if (new Set(list.map((group) => group.id)).size !== list.length)
      issue('Two editor groups have the same id');
    if (!list.some((group) => group.id === groups.activeGroupId))
      issue('The active group is not in the split');
    const placed = list.flatMap((group) => group.tabIds);
    const ids = tabs.map((tab) => tab.id);
    if (new Set(placed).size !== placed.length) issue('A tab is in two editor groups');
    if (placed.length !== ids.length || !ids.every((id) => placed.includes(id)))
      issue('Every tab must be in exactly one editor group');
  });

export const PanelLayoutSchema = z.object({
  sidebarWidth: z.number(),
  rightPanel: z.object({ open: z.boolean(), width: z.number(), view: z.string().nullable() }),
  bottomPanel: z.object({ open: z.boolean(), height: z.number(), view: z.string().nullable() }),
});

export const DatabaseWorkspaceSchema = z.object({
  activeConnectionId: z.string().nullable(),
  connections: z.array(ConnectionTabsSchema),
  layout: PanelLayoutSchema,
});

export const AppletWorkspaceSchema = z.object({
  layout: PanelLayoutSchema,
  data: z.unknown(),
});

export const WorkspaceStateSchema = z.object({
  windowId: z.string(),
  activeApplet: AppletIdSchema,
  database: DatabaseWorkspaceSchema,
  applets: z.record(AppletIdSchema, AppletWorkspaceSchema),
  activeProject: ActiveProjectSchema.nullable().default(null),
});

export const DraftSchema = z.object({
  tabId: z.string(),
  content: z.string(),
  cursor: z.number().int().nonnegative(),
  selection: z.object({ from: z.number().int(), to: z.number().int() }).nullable(),
  updatedAt: z.string(),
});

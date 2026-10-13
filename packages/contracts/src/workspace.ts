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
}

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

export const ConnectionTabsSchema = z.object({
  connectionId: z.string(),
  tabs: z.array(TabStateSchema),
  activeTabId: z.string().nullable(),
  database: z.string().nullable(),
  schema: z.string().nullable(),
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

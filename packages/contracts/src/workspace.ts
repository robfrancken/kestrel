import { z } from 'zod';

// Spec 02 §2.10. UI-state keys are namespaced by feature, e.g. `tableBrowser.columns:<connectionId>:<db>.<schema>.<table>`.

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

export interface WorkspaceState {
  windowId: string;
  activeConnectionId: string | null;
  connections: ConnectionTabs[];
  layout: {
    sidebarWidth: number;
    rightPanel: { open: boolean; width: number; view: string | null };
    bottomPanel: { open: boolean; height: number; view: string | null };
  };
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

export const WorkspaceStateSchema = z.object({
  windowId: z.string(),
  activeConnectionId: z.string().nullable(),
  connections: z.array(ConnectionTabsSchema),
  layout: z.object({
    sidebarWidth: z.number(),
    rightPanel: z.object({ open: z.boolean(), width: z.number(), view: z.string().nullable() }),
    bottomPanel: z.object({ open: z.boolean(), height: z.number(), view: z.string().nullable() }),
  }),
});

export const DraftSchema = z.object({
  tabId: z.string(),
  content: z.string(),
  cursor: z.number().int().nonnegative(),
  selection: z.object({ from: z.number().int(), to: z.number().int() }).nullable(),
  updatedAt: z.string(),
});

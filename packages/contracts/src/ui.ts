import { z } from 'zod';

// The UI types other contracts depend on: KeybindingSpec and MenuId (spec 02 §9.1, used by settings and the menu
// model), and the preload API (spec 02 §10, implemented by WP 1.8 and consumed by WP 0.4).

export interface KeybindingSpec {
  key?: string;
  mac?: string;
  win?: string;
  linux?: string;
} // 'Mod+Shift+Enter'

export type MenuId =
  | 'app.file'
  | 'app.edit'
  | 'app.view'
  | 'app.connection'
  | 'app.query'
  | 'app.window'
  | 'app.help'
  | 'objectContext'
  | 'connectionContext'
  | 'tabContext'
  | 'gridContext'
  | 'editorContext'
  | 'tableToolbar'
  | 'resultToolbar'
  | 'welcomeActions';

export interface PreloadApi {
  platform: 'darwin' | 'win32' | 'linux';
  versions: { app: string; electron: string; chrome: string; node: string };
  windowId: string;
  isTestBuild: boolean;
  connectCore(): Promise<MessagePort>; // call again after a core restart
  onCoreRestart(cb: () => void): () => void;
  // `grant` (ROB-99): main grants the core what the user picks, before the paths come back: open lets it read the
  // chosen files, save write the chosen path, directory create files in the chosen folder, each for an hour. Only the
  // transfer and import/export dialogs set it; key, tool, command and folder pickers never do.
  dialogs: {
    openFile(opts: {
      title?: string;
      // The folder the dialog opens in (database 1.x §6.2); main re-validates it.
      defaultPath?: string;
      filters?: { name: string; extensions: string[] }[];
      multiple?: boolean;
      grant?: boolean;
    }): Promise<string[] | null>;
    saveFile(opts: {
      title?: string;
      defaultPath?: string;
      filters?: { name: string; extensions: string[] }[];
      grant?: boolean;
    }): Promise<string | null>;
    openDirectory(opts: { title?: string; grant?: boolean }): Promise<string | null>;
  };
  shell: { openExternal(url: string): Promise<void>; showItemInFolder(path: string): void };
  menu: {
    setModel(model: MenuModel): void; // native application menu
    onCommand(cb: (commandId: string, args?: unknown) => void): () => void;
  };
  window: {
    setAccent(color: string | null): void; // tints the native frame where supported
    // The resolved theme background as '#rrggbb' (theming design §10): new windows open with it and the native
    // frame matches.
    setBackground(color: string): void;
    setTitle(title: string): void;
    newWindow(opts?: { connectionId?: string }): void;
    close(): void;
    onOpenRequest(cb: (req: OpenRequest) => void): () => void; // command line and file associations
  };
}

export type OpenRequest = { kind: 'url'; url: string } | { kind: 'file'; path: string };

export interface MenuModel {
  menus: { id: MenuId; label: string; items: MenuModelItem[] }[];
}
export type MenuModelItem =
  | {
      type: 'command';
      commandId: string;
      label: string;
      accelerator: string | null;
      enabled: boolean;
      args?: unknown;
    }
  | { type: 'separator' }
  | { type: 'role'; role: string } // Electron roles: undo, copy, quit…
  | { type: 'submenu'; label: string; items: MenuModelItem[] };

export const KeybindingSpecSchema = z.object({
  key: z.string().optional(),
  mac: z.string().optional(),
  win: z.string().optional(),
  linux: z.string().optional(),
});

export const MenuIdSchema = z.enum([
  'app.file',
  'app.edit',
  'app.view',
  'app.connection',
  'app.query',
  'app.window',
  'app.help',
  'objectContext',
  'connectionContext',
  'tabContext',
  'gridContext',
  'editorContext',
  'tableToolbar',
  'resultToolbar',
  'welcomeActions',
]);

export const OpenRequestSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('url'), url: z.string() }),
  z.object({ kind: z.literal('file'), path: z.string() }),
]);

// Recursive (submenus), so the schema is declared with its type.
export const MenuModelItemSchema: z.ZodType<MenuModelItem> = z.lazy(() =>
  z.discriminatedUnion('type', [
    z.object({
      type: z.literal('command'),
      commandId: z.string(),
      label: z.string(),
      accelerator: z.string().nullable(),
      enabled: z.boolean(),
      args: z.unknown().optional(),
    }),
    z.object({ type: z.literal('separator') }),
    z.object({ type: z.literal('role'), role: z.string() }),
    z.object({ type: z.literal('submenu'), label: z.string(), items: z.array(MenuModelItemSchema) }),
  ]),
);

export const MenuModelSchema = z.object({
  menus: z.array(z.object({ id: MenuIdSchema, label: z.string(), items: z.array(MenuModelItemSchema) })),
});

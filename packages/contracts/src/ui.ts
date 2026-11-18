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

/**
 * ROB-121: what an open dialog's pick is for. `import`: a file of connections the core parses (connections.importFile,
 * .external.read); the renderer never sees its bytes, and it lasts an hour. `database`: a SQLite file to open, create,
 * back up and restore over. `key`: a TLS or SSH key to sign in with. Main words a `database` or `key` dialog itself,
 * and those grants last while a saved connection or server holds the path. `plugin` (WP 5.2): a `.suitedriver` file to
 * install (plugins.installFile), for an hour, like `import`.
 */
export type OpenFileGrant = 'import' | 'database' | 'key' | 'plugin';
/** ROB-121: a save dialog's pick is a new SQLite file to create (as OpenFileGrant's `database`). */
export type SaveFileGrant = 'database';
/**
 * ROB-121: a directory dialog's pick is a folder for a Project or a code run: the core reads it, writes its project
 * file there and runs code in it. Main words the dialog itself; the grant lasts while a Project or a window's code tab
 * holds the folder. `sync` (WP 5.20): a sync target, a folder or a git work tree the core reads and writes while sync
 * is set to it.
 */
export type OpenDirectoryGrant = 'project' | 'sync';

export interface PreloadApi {
  platform: 'darwin' | 'win32' | 'linux';
  versions: { app: string; electron: string; chrome: string; node: string };
  windowId: string;
  isTestBuild: boolean;
  connectCore(): Promise<MessagePort>; // call again after a core restart
  onCoreRestart(cb: () => void): () => void;
  // `grant` (ROB-99, ROB-121): main grants the core what the user picks, before the paths come back, and each grant
  // serves only its own use. `true` is for the transfer and import/export dialogs, for an hour: open lets the core read
  // the chosen files, save write the chosen path, directory create files in the chosen folder. The others name what
  // the pick is for (OpenFileGrant, SaveFileGrant, OpenDirectoryGrant). Command and tool pickers never grant: the core
  // asks main before a configured program first runs (main.confirmProgram).
  dialogs: {
    openFile(opts: {
      title?: string;
      // The folder the dialog opens in (database 1.x §6.2); main re-validates it.
      defaultPath?: string;
      filters?: { name: string; extensions: string[] }[];
      multiple?: boolean;
      grant?: boolean | OpenFileGrant;
    }): Promise<string[] | null>;
    saveFile(opts: {
      title?: string;
      defaultPath?: string;
      filters?: { name: string; extensions: string[] }[];
      grant?: boolean | SaveFileGrant;
    }): Promise<string | null>;
    openDirectory(opts: { title?: string; grant?: boolean | OpenDirectoryGrant }): Promise<string | null>;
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

/**
 * Where a link came from (UI clarity audit 2, item 28). Only the main process sets it: a link from outside the app
 * (argv, `open-url`, a second instance) is `external` whatever it says about itself, and a click on one of the app's
 * own OS notifications is `notification`. The link's confirmation sheet makes the same checks either way; only its
 * wording changes. A request without one is external.
 */
export type OpenRequestSource = 'external' | 'notification';

export type OpenRequest =
  { kind: 'url'; url: string; source?: OpenRequestSource } | { kind: 'file'; path: string };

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
      // false: the menu shows the accelerator but leaves the key to the page, as for an editor's own keys (⌘F, ⌘D…),
      // which the menu would otherwise take. Omitted: the menu registers it.
      registerAccelerator?: boolean;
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

export const OpenRequestSourceSchema = z.enum(['external', 'notification']);

export const OpenRequestSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('url'), url: z.string(), source: OpenRequestSourceSchema.optional() }),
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
      registerAccelerator: z.boolean().optional(),
    }),
    z.object({ type: z.literal('separator') }),
    z.object({ type: z.literal('role'), role: z.string() }),
    z.object({ type: z.literal('submenu'), label: z.string(), items: z.array(MenuModelItemSchema) }),
  ]),
);

export const MenuModelSchema = z.object({
  menus: z.array(z.object({ id: MenuIdSchema, label: z.string(), items: z.array(MenuModelItemSchema) })),
});

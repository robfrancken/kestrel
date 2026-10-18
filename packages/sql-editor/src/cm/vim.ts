import { defaultKeymap, toggleTabFocusMode } from '@codemirror/commands';
import { Facet, Prec, type Extension } from '@codemirror/state';
import { EditorView, keymap, runScopeHandlers, ViewPlugin, type KeyBinding } from '@codemirror/view';
import type * as VimModule from '@replit/codemirror-vim';

import type { ExCommandEvent, KeyBindings } from '../api';
import { editorBindings, keyBinding, keyOf, platformKeys, toCodeMirrorKey } from './keymap';

// WP 10.3 (SQL-16): Vim key bindings, from @replit/codemirror-vim. The editor's key-bindings compartment holds
// nothing in default mode; Vim mode loads the extension (its own chunk) the first time an editor asks for it.
//
// Keys (spec E8): a chord the app reserves always reaches the app, untouched; run, run all, format and the tab-focus
// toggle come next, in every mode; Vim gets everything else, the editor's own keys included.

export type ExCommand = ExCommandEvent['name'];

export interface VimOptions {
  /** Key specs ('Mod+W', 'Ctrl+Shift+Tab') that always bubble to the app. */
  reservedKeys: readonly string[];
  /** The editor's own keymap overrides (the `keymap` prop), for run and format. */
  keymap: Record<string, string>;
  onExCommand: (command: ExCommand) => void;
}

type Vim = typeof VimModule;

/** Loads the extension. An object, so a test can spy on the import. */
export const vimLoader = { load: (): Promise<Vim> => import('@replit/codemirror-vim') };

/** Receives this editor's ex commands. Vim's ex commands are global; each finds its editor's listener here. */
const exCommandListener = Facet.define<(command: ExCommand) => void>();

/** Keymap scopes the key router runs ahead of Vim (no other scope uses them). */
const RESERVED = 'sql-editor-vim-reserved';
const FIRST = 'sql-editor-vim-first';

/** The editor commands that work in every Vim mode. */
const FIRST_COMMANDS = ['query.run', 'query.runAll', 'query.format'];

/** Off macOS, Ctrl+C, Ctrl+X and Ctrl+V stay copy, cut and paste (the Edit menu's roles); Ctrl+Q is visual block. */
const CLIPBOARD_KEYS = platformKeys({ mac: [], other: ['Ctrl-c', 'Ctrl-x', 'Ctrl-v'] });

/** CodeMirror's own tab-focus key (Ctrl+M, ⇧⌥M on macOS), so keyboard users can always leave the editor. */
const TAB_FOCUS_KEY = keyOf(defaultKeymap.find((binding) => binding.run === toggleTabFocusMode) ?? {});

/**
 * Lets a key event through the editor as if it weren't there. CodeMirror's later handlers (Vim's and the keymaps)
 * skip an event whose default is prevented, so `defaultPrevented` reads true until the event leaves the editor;
 * `restore` (on the editor's outer element) puts it back, and the browser's default action and the app's keyboard
 * dispatch see an untouched event. Calling preventDefault() instead would stop both.
 */
function passThrough(event: KeyboardEvent): void {
  Object.defineProperty(event, 'defaultPrevented', { value: true, configurable: true });
}

function restore(event: Event): void {
  if (Object.hasOwn(event, 'defaultPrevented'))
    delete (event as { defaultPrevented?: boolean }).defaultPrevented;
}

/** Runs before Vim: reserved chords pass through; the FIRST bindings run. */
const keyRouter = ViewPlugin.fromClass(
  class {
    constructor(readonly view: EditorView) {
      view.dom.addEventListener('keydown', restore);
    }

    destroy(): void {
      this.view.dom.removeEventListener('keydown', restore);
    }
  },
  {
    eventHandlers: {
      keydown(event, view) {
        if (runScopeHandlers(view, event, RESERVED)) {
          passThrough(event);
          return false;
        }
        return runScopeHandlers(view, event, FIRST);
      },
    },
  },
);

/** The router's bindings: the reserved chords, then run, run all, format (with the overrides) and tab focus. */
function routedBindings(options: VimOptions): KeyBinding[] {
  const pass = (): boolean => true;
  const reserved = [
    ...options.reservedKeys
      .map(toCodeMirrorKey)
      .filter((key): key is string => key !== null && !key.includes(' ')),
    ...CLIPBOARD_KEYS,
  ].map((key) => ({ ...keyBinding(key, pass), scope: RESERVED }));
  const first = [
    ...editorBindings(options.keymap, FIRST_COMMANDS),
    ...(TAB_FOCUS_KEY ? [keyBinding(TAB_FOCUS_KEY, toggleTabFocusMode)] : []),
  ].map((binding) => ({ ...binding, scope: FIRST }));
  return [...reserved, ...first];
}

/** The status line (mode and pending keys) is announced politely. Mode names are Vim notation, not translated. */
const statusLineA11y = (getCM: Vim['getCM']): Extension =>
  ViewPlugin.define((view) => {
    let labelled: Element | null = null;
    const label = (): void => {
      const bar = getCM(view)?.state.statusbar;
      if (!(bar instanceof HTMLElement) || bar === labelled) return;
      bar.setAttribute('role', 'status');
      bar.setAttribute('aria-live', 'polite');
      bar.dataset.testid = 'sql-editor.vimStatus';
      labelled = bar;
    };
    label();
    return { update: label };
  });

/** The status line in the editor's colours (spec 03 §3: tokens only). */
const vimTheme = EditorView.theme({
  '.cm-vim-panel': {
    padding: '1px 10px',
    fontFamily: 'var(--suite-font-mono, ui-monospace, monospace)',
    fontSize: '11px',
    color: 'var(--foreground)',
    backgroundColor: 'var(--background)',
  },
  // The extension colours its messages ("Not an editor command") with an inline red.
  '.cm-vim-message': { color: 'var(--editor-error) !important' },
  '.cm-panel.cm-vim-panel input': {
    color: 'var(--foreground)',
    backgroundColor: 'transparent',
    border: 'none',
    fontFamily: 'inherit',
    fontSize: 'inherit',
  },
});

/**
 * The extension writes "+ to the clipboard on yank and reads the clipboard on put, but puts it linewise or not by
 * its last yank, even when the clipboard has changed since (a line yanked, a word copied elsewhere: the word lost its
 * last character). The register follows the clipboard whenever it may have changed: when the editor gets the focus
 * back, and after a copy or cut in it. Text ending in a line break is linewise, as in Vim.
 */
function clipboardSync(Vim: Vim['Vim']): Extension {
  const sync = (): void => {
    navigator.clipboard?.readText().then(
      (text) => {
        const register = Vim.getRegisterController().registers['+'];
        if (register && text !== register.toString()) register.setText(text, text.endsWith('\n'));
      },
      () => undefined,
    );
  };
  // The clipboard holds a copy or cut only after its event.
  const later = (): void => void setTimeout(sync);
  return EditorView.domEventObservers({ focus: sync, copy: later, cut: later });
}

/** Sets up Vim's global state, once per page (the ex commands the app handles, "*), and returns the extras. */
function configure({ Vim, getCM }: Vim): Extension {
  const emit =
    (command: ExCommand) =>
    (cm: { cm6: unknown }): void => {
      const view = cm.cm6;
      if (view instanceof EditorView)
        for (const listener of view.state.facet(exCommandListener)) listener(command);
    };
  // Only these four reach the app. The extension has no :!, :read or :edit, so nothing runs a program or reads a file.
  Vim.defineEx('write', 'w', emit('write'));
  Vim.defineEx('quit', 'q', emit('quit'));
  Vim.defineEx('wq', 'wq', emit('writeQuit'));
  Vim.defineEx('xit', 'x', emit('writeQuit'));
  // "* is the system clipboard too, as in Vim on Windows and macOS: it selects the extension's "+ register.
  Vim.defineAction('setRegister', (_cm, args, vim) => {
    vim.inputState.registerName = args.selectedCharacter === '*' ? '+' : args.selectedCharacter;
  });
  // Lowest, so the status line's plugin is built after the panels plugin (default precedence) has made the line.
  return [clipboardSync(Vim), Prec.lowest(statusLineA11y(getCM))];
}

let loading: Promise<{ vim: Vim; extras: Extension }> | null = null;

function loadVim(): Promise<{ vim: Vim; extras: Extension }> {
  loading ??= vimLoader.load().then(
    (vim) => ({ vim, extras: configure(vim) }),
    (error: unknown) => {
      loading = null;
      throw error;
    },
  );
  return loading;
}

/**
 * The key-bindings compartment's content: nothing for 'default'; for 'vim', the key router and the extension at the
 * highest precedence (in that order), the router's bindings, the ex-command listener, the theme, the clipboard
 * register's sync and the status line's accessibility.
 */
export async function keyBindingsExtension(mode: KeyBindings, options: VimOptions): Promise<Extension> {
  if (mode !== 'vim') return [];
  const { vim, extras } = await loadVim();
  return [
    Prec.highest([keyRouter, vim.vim({ status: true })]),
    keymap.of(routedBindings(options)),
    exCommandListener.of(options.onExCommand),
    vimTheme,
    extras,
  ];
}

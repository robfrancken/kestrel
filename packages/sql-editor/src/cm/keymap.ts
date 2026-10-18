import { closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, historyKeymap, indentWithTab, redo, toggleComment, undo } from '@codemirror/commands';
import { lintKeymap } from '@codemirror/lint';
import { openSearchPanel, searchKeymap, selectNextOccurrence } from '@codemirror/search';
import { Prec, type Extension } from '@codemirror/state';
import { keymap, type Command, type KeyBinding } from '@codemirror/view';

import { requestFormat } from './format';
import { runAll, runStatement } from './run';

// The editor's keys (spec 03 §7.2 "Editor-internal keys", plus the query keys WP 2.3 binds as commands) and the
// user's overrides from the `keymap` prop. An override replaces the default: the default key no longer runs the
// action, and no CodeMirror default bound to it takes over either.

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform);

/** Ctrl+H/⌥⌘F: the search panel with the focus in its replace field. */
const openReplace: Command = (view) => {
  openSearchPanel(view);
  const field = view.dom.querySelector<HTMLInputElement>('.cm-search input[name=replace]');
  field?.focus();
  field?.select();
  return true;
};

interface EditorCommand {
  run: Command;
  /** CodeMirror key names: one list for macOS, one for Windows and Linux. */
  mac: string[];
  other: string[];
}

export const EDITOR_COMMANDS: Record<string, EditorCommand> = {
  'query.run': { run: runStatement, mac: ['Mod-Enter'], other: ['Mod-Enter'] },
  'query.runAll': { run: runAll, mac: ['Mod-Shift-Enter'], other: ['Mod-Shift-Enter'] },
  'query.format': { run: requestFormat, mac: ['Shift-Alt-f'], other: ['Shift-Alt-f'] },
  'editor.toggleComment': { run: toggleComment, mac: ['Mod-/'], other: ['Mod-/'] },
  'editor.find': { run: openSearchPanel, mac: ['Mod-f'], other: ['Mod-f'] },
  'editor.replace': { run: openReplace, mac: ['Mod-Alt-f'], other: ['Ctrl-h'] },
  'editor.addNextOccurrence': { run: selectNextOccurrence, mac: ['Mod-d'], other: ['Mod-d'] },
  'editor.undo': { run: undo, mac: ['Mod-z'], other: ['Mod-z'] },
  'editor.redo': { run: redo, mac: ['Mod-Shift-z'], other: ['Mod-y', 'Mod-Shift-z'] },
};

/** Modifier names a user might write, as CodeMirror spells them. */
const MODIFIERS: Record<string, string> = {
  mod: 'Mod',
  shift: 'Shift',
  alt: 'Alt',
  option: 'Alt',
  opt: 'Alt',
  ctrl: 'Ctrl',
  control: 'Ctrl',
  meta: 'Meta',
  cmd: 'Meta',
  command: 'Meta',
  super: 'Meta',
  win: 'Meta',
};

/**
 * 'Mod+Shift+Enter' (KeybindingSpec) → 'Mod-Shift-Enter' (CodeMirror); '' → null (unbound). A key CodeMirror
 * wouldn't understand (an unknown modifier, no key) is null too: CodeMirror throws on it, which would break every key.
 */
export function toCodeMirrorKey(spec: string): string | null {
  const trimmed = spec.trim();
  if (!trimmed || /\+$/.test(trimmed.replace(/\+\+$/, '+x'))) return null;
  const parts = trimmed.split(/\+(?!$)/);
  const base = parts.pop() ?? '';
  const modifiers: string[] = [];
  for (const part of parts) {
    const modifier = MODIFIERS[part.toLowerCase()];
    if (!modifier) return null;
    modifiers.push(modifier);
  }
  return [...modifiers, /^[A-Z]$/.test(base) ? base.toLowerCase() : base].join('-');
}

/** A key name in one comparable form for this platform: modifiers resolved and sorted, letters lower case. */
function normalize(name: string): string {
  const parts = name.split(/-(?!$)/);
  const base = parts.pop() ?? '';
  const modifiers = parts.map((part) => {
    const lower = part.toLowerCase();
    if (lower === 'mod') return isMac ? 'meta' : 'ctrl';
    if (lower === 'cmd' || lower === 'm') return 'meta';
    if (lower === 'control' || lower === 'c') return 'ctrl';
    if (lower === 'a') return 'alt';
    if (lower === 's') return 'shift';
    return lower;
  });
  return [...new Set(modifiers)]
    .sort()
    .concat(base.length === 1 ? base.toLowerCase() : base)
    .join('-');
}

/** The key a CodeMirror binding uses on this platform. */
export const keyOf = (binding: KeyBinding): string | undefined =>
  (isMac ? binding.mac : /Win/.test(navigator.platform) ? binding.win : binding.linux) ?? binding.key;

const MANAGED_COMMANDS = new Set<Command>(Object.values(EDITOR_COMMANDS).map((command) => command.run));

/** CodeMirror's default bindings minus our actions and anything on the keys our actions use by default. */
function baseBindings(): readonly KeyBinding[] {
  const managedKeys = new Set(
    Object.values(EDITOR_COMMANDS).flatMap((command) => (isMac ? command.mac : command.other).map(normalize)),
  );
  const defaults = [
    ...closeBracketsKeymap,
    ...defaultKeymap,
    ...searchKeymap,
    ...historyKeymap,
    ...completionKeymap,
    ...lintKeymap,
    indentWithTab,
  ];
  return defaults.filter((binding) => {
    if (binding.run && MANAGED_COMMANDS.has(binding.run)) return false;
    const key = keyOf(binding);
    return !key || !managedKeys.has(normalize(key));
  });
}

/**
 * On macOS, Option with a letter or digit types a character (⌥⇧F is 'Ï'), and CodeMirror leaves such keys to
 * typing. Bindings like that are matched by the physical key instead, with exactly the modifiers they name.
 */
function physicalBinding(key: string, run: Command): KeyBinding | null {
  if (!isMac) return null;
  const parts = normalize(key).split('-');
  const base = parts.pop() ?? '';
  if (
    !parts.includes('alt') ||
    parts.includes('meta') ||
    parts.includes('ctrl') ||
    !/^[a-z0-9]$/.test(base)
  ) {
    return null;
  }
  const code = base.toUpperCase().charCodeAt(0);
  const shift = parts.includes('shift');
  return {
    any: (view, event) =>
      event.keyCode === code &&
      event.altKey &&
      event.shiftKey === shift &&
      !event.metaKey &&
      !event.ctrlKey &&
      run(view),
  };
}

/** A binding of `key` (a CodeMirror key name) to `run`, matched by the physical key where macOS needs it. */
export const keyBinding = (key: string, run: Command): KeyBinding =>
  physicalBinding(key, run) ?? { key, run, preventDefault: true };

/** This platform's keys of a command: its macOS list or its Windows and Linux list. */
export const platformKeys = (keys: { mac: string[]; other: string[] }): string[] =>
  isMac ? keys.mac : keys.other;

/** The bindings of the editor commands `ids` (all of them by default) with `overrides` applied. */
export function editorBindings(
  overrides: Record<string, string>,
  ids: readonly string[] = Object.keys(EDITOR_COMMANDS),
): KeyBinding[] {
  const bindings: KeyBinding[] = [];
  for (const id of ids) {
    const command = EDITOR_COMMANDS[id];
    if (!command) continue;
    const override = overrides[id];
    const keys =
      override === undefined
        ? platformKeys(command)
        : [toCodeMirrorKey(override)].filter((key): key is string => key !== null);
    for (const key of keys) bindings.push(keyBinding(key, command.run));
  }
  return bindings;
}

/** The editor's keymap with `overrides` (command id → key, '' = unbound) applied. */
export function editorKeymap(overrides: Record<string, string>): Extension {
  return [Prec.high(keymap.of(editorBindings(overrides))), keymap.of(baseBindings())];
}

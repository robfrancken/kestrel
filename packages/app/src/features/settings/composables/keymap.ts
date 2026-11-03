import type { KeybindingSpec } from '@suite/contracts';

import {
  chordFromEvent,
  formatChord,
  parseChord,
  type Keymap,
  type Platform,
} from '#app/services/keybindings';

// The keymap editor's logic (WP 2.7 item 4): rows for every registered command, recording a combination as a
// binding spec, and the overrides each action writes to `keymap.overrides`.

export type Overrides = Record<string, KeybindingSpec | null>;

export interface KeymapRow {
  id: string;
  /** i18n keys. */
  title: string;
  category: string | null;
  /** The binding shown, in the platform's style; null when unbound. */
  binding: string | null;
  source: 'default' | 'user';
  /** Other commands bound to the same chord that can run at the same moment: the key runs only one of them. */
  conflicts: string[];
  /** Other commands bound to the same chord that don't clash: another applet's, or a default that shares it by design. */
  shared: string[];
}

const MODIFIER_KEYS = new Set(['shift', 'control', 'meta', 'alt', 'os', 'altgraph']);

const KEY_TEXT: Record<string, string> = {
  ' ': 'Space',
  '+': 'Plus',
  arrowup: 'Up',
  arrowdown: 'Down',
  arrowleft: 'Left',
  arrowright: 'Right',
  escape: 'Escape',
  enter: 'Enter',
  tab: 'Tab',
  backspace: 'Backspace',
  delete: 'Delete',
};

/**
 * The binding spec a key press records ('Mod+Alt+K'), with the platform's primary modifier written as Mod so the
 * binding means the same on every platform; null while only modifiers are down.
 */
export function specFromEvent(
  event: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
  platform: Platform,
): string | null {
  if (MODIFIER_KEYS.has(event.key.toLowerCase())) return null;
  const chord = chordFromEvent(event);
  const mac = platform === 'darwin';
  const parts: string[] = [];
  if (mac ? chord.meta : chord.ctrl) parts.push('Mod');
  if (mac && chord.ctrl) parts.push('Ctrl');
  if (!mac && chord.meta) parts.push('Meta');
  if (chord.alt) parts.push('Alt');
  if (chord.shift) parts.push('Shift');
  const key = chord.key;
  parts.push(
    KEY_TEXT[key] ?? (key.length === 1 ? key.toUpperCase() : key.charAt(0).toUpperCase() + key.slice(1)),
  );
  return parts.join('+');
}

/** One row per registered command, in registration order. */
export function keymapRows(
  commands: Iterable<{ id: string; title: string; category?: string | undefined }>,
  keymap: Keymap,
  overrides: Overrides,
  platform: Platform,
): KeymapRow[] {
  return [...commands].map((command) => {
    const chord = keymap.chordFor(command.id);
    const conflicts = keymap.clashing(command.id);
    return {
      id: command.id,
      title: command.title,
      category: command.category ?? null,
      binding: chord ? formatChord(chord, platform) : null,
      source: Object.hasOwn(overrides, command.id) ? 'user' : 'default',
      conflicts,
      shared: chord
        ? keymap.commandsFor(chord).filter((id) => id !== command.id && !conflicts.includes(id))
        : [],
    };
  });
}

/** Commands other than `commandId` that `spec` would clash with: ones that can run at the same moment. */
export function collisions(keymap: Keymap, spec: string, commandId: string, platform: Platform): string[] {
  const chord = parseChord(spec, platform);
  return chord ? keymap.clashing(commandId, chord) : [];
}

/** Overrides after binding `commandId` to `spec`, unbinding `unbind` (the "reassign" choice). */
export function rebind(
  overrides: Overrides,
  commandId: string,
  spec: string,
  unbind: string[] = [],
): Overrides {
  const next: Overrides = { ...overrides, [commandId]: { key: spec } };
  for (const id of unbind) next[id] = null;
  return next;
}

export function unbind(overrides: Overrides, commandIds: string[]): Overrides {
  const next: Overrides = { ...overrides };
  for (const id of commandIds) next[id] = null;
  return next;
}

export function resetOne(overrides: Overrides, commandId: string): Overrides {
  const next: Overrides = { ...overrides };
  delete next[commandId];
  return next;
}

/** Whether a row matches the search: words in its title, category or id, or its shortcut text. */
export function rowMatches(
  row: KeymapRow,
  query: string,
  text: { title: string; category: string },
): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = `${text.category} ${text.title} ${row.id} ${row.binding ?? ''}`.toLowerCase();
  return words.every((word) => haystack.includes(word));
}

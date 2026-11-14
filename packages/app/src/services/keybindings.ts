import type { KeybindingSpec } from '@suite/contracts';

// Keybindings (WP 0.4 item 6): parse 'Mod+Shift+P', pick the platform's variant, match keyboard events, and render
// shortcuts for menus (Electron accelerators) and hints (⇧⌘P or Ctrl+Shift+P).

export type Platform = 'darwin' | 'win32' | 'linux';

/** One resolved key combination. `key` is lower case: 'p', '1', 'enter', 'tab', 'f5', ',', 'arrowup'. */
export interface Chord {
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
}

const ALIASES: Record<string, string> = {
  return: 'enter',
  esc: 'escape',
  up: 'arrowup',
  down: 'arrowdown',
  left: 'arrowleft',
  right: 'arrowright',
  del: 'delete',
  space: ' ',
  comma: ',',
  period: '.',
  plus: '+',
};

/** Parses 'Mod+Shift+P' for a platform. Returns null for an empty or malformed spec. */
export function parseChord(text: string, platform: Platform): Chord | null {
  const parts = text.split('+').map((p) => p.trim());
  // 'Mod++' means Mod and the plus key.
  if (text.endsWith('++')) parts.splice(parts.length - 2, 2, '+');
  const chord: Chord = { ctrl: false, meta: false, alt: false, shift: false, key: '' };
  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === 'mod') {
      if (platform === 'darwin') chord.meta = true;
      else chord.ctrl = true;
    } else if (lower === 'ctrl' || lower === 'control') chord.ctrl = true;
    else if (lower === 'cmd' || lower === 'meta' || lower === 'command') chord.meta = true;
    else if (lower === 'alt' || lower === 'option') chord.alt = true;
    else if (lower === 'shift') chord.shift = true;
    else if (chord.key === '' && lower !== '') chord.key = ALIASES[lower] ?? lower;
    else return null;
  }
  return chord.key === '' ? null : chord;
}

/** The binding text that applies on `platform`: its own variant, else `key`. */
export function specFor(spec: KeybindingSpec, platform: Platform): string | null {
  const own = platform === 'darwin' ? spec.mac : platform === 'win32' ? spec.win : spec.linux;
  return own ?? spec.key ?? null;
}

export const chordId = (c: Chord): string =>
  `${c.ctrl ? 'ctrl+' : ''}${c.meta ? 'meta+' : ''}${c.alt ? 'alt+' : ''}${c.shift ? 'shift+' : ''}${c.key}`;

/**
 * The key an event names: the ASCII letter or digit it types (so shortcuts follow AZERTY or Dvorak), else its
 * physical letter or digit (so ⌥-letters on macOS and unshifted AZERTY digits still match), else `event.key`.
 */
function eventKey(event: Pick<KeyboardEvent, 'key' | 'code'>): string {
  if (/^[a-z0-9]$/i.test(event.key)) return event.key.toLowerCase();
  const letter = /^Key([A-Z])$/.exec(event.code);
  if (letter?.[1]) return letter[1].toLowerCase();
  const digit = /^Digit(\d)$/.exec(event.code);
  if (digit?.[1]) return digit[1];
  return event.key.toLowerCase();
}

export function chordFromEvent(
  event: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
): Chord {
  return {
    ctrl: event.ctrlKey,
    meta: event.metaKey,
    alt: event.altKey,
    shift: event.shiftKey,
    key: eventKey(event),
  };
}

/** A chord with Ctrl, Cmd or Alt, or a function key: these fire even while typing. */
export function isGlobalChord(c: Chord): boolean {
  return c.ctrl || c.meta || c.alt || /^f\d{1,2}$/.test(c.key);
}

const KEY_NAMES: Record<string, string> = {
  enter: 'Enter',
  escape: 'Esc',
  tab: 'Tab',
  arrowup: 'Up',
  arrowdown: 'Down',
  arrowleft: 'Left',
  arrowright: 'Right',
  backspace: 'Backspace',
  delete: 'Delete',
  ' ': 'Space',
};
const keyName = (key: string): string =>
  KEY_NAMES[key] ?? (key.length === 1 ? key.toUpperCase() : key.toUpperCase());

/** Named keys Electron's accelerators know besides letters, digits, punctuation and F1–F24 (`KEY_NAMES` aside). */
const ACCELERATOR_KEYS = new Set([
  'home',
  'end',
  'pageup',
  'pagedown',
  'insert',
  'capslock',
  'numlock',
  'scrolllock',
  'printscreen',
]);

/** Whether Electron can express a key in an accelerator: anything else would be refused or mean another key. */
const acceleratorKey = (key: string): boolean =>
  Object.hasOwn(KEY_NAMES, key) ||
  ACCELERATOR_KEYS.has(key) ||
  /^[a-z0-9`~!@#$%^&*()\-_=+[\]{}\\|;:'",.<>/?]$/.test(key) ||
  /^f([1-9]|1\d|2[0-4])$/.test(key);

/**
 * An Electron accelerator, e.g. 'CmdOrCtrl+Shift+P' (spec 02 §10, MenuModel); null for a chord whose key Electron
 * can't express, so a menu shows no shortcut rather than a wrong one.
 */
export function toAccelerator(c: Chord, platform: Platform): string | null {
  if (!acceleratorKey(c.key)) return null;
  const parts: string[] = [];
  const mod = platform === 'darwin' ? c.meta : c.ctrl;
  if (mod) parts.push('CmdOrCtrl');
  if (c.ctrl && platform === 'darwin') parts.push('Ctrl');
  if (c.meta && platform !== 'darwin') parts.push('Super');
  if (c.alt) parts.push('Alt');
  if (c.shift) parts.push('Shift');
  // '+' separates an accelerator's parts, so the key itself is 'Plus'.
  parts.push(KEY_NAMES[c.key] === 'Enter' ? 'Return' : c.key === '+' ? 'Plus' : keyName(c.key));
  return parts.join('+');
}

const MAC_SYMBOLS: Record<string, string> = {
  enter: '↩',
  escape: '⎋',
  tab: '⇥',
  arrowup: '↑',
  arrowdown: '↓',
  arrowleft: '←',
  arrowright: '→',
  backspace: '⌫',
  delete: '⌦',
};

/** What a shortcut hint shows: '⌃⇧⌘P' on macOS, 'Ctrl+Shift+P' elsewhere. */
export function formatChord(c: Chord, platform: Platform): string {
  if (platform === 'darwin') {
    return `${c.ctrl ? '⌃' : ''}${c.alt ? '⌥' : ''}${c.shift ? '⇧' : ''}${c.meta ? '⌘' : ''}${MAC_SYMBOLS[c.key] ?? keyName(c.key)}`;
  }
  const parts: string[] = [];
  if (c.ctrl) parts.push('Ctrl');
  if (c.meta) parts.push(platform === 'win32' ? 'Win' : 'Super');
  if (c.alt) parts.push('Alt');
  if (c.shift) parts.push('Shift');
  parts.push(keyName(c.key));
  return parts.join('+');
}

export interface Keymap {
  /** The chord bound to a command, after the user's overrides; null when unbound. */
  chordFor(commandId: string): Chord | null;
  /** Commands bound to an event's chord, in registration order. */
  commandsFor(chord: Chord): string[];
  /**
   * Commands bound to `chord` (default: the command's own) that clash with the command: their applets overlap, so the
   * key runs only the first one enabled. Commands of different applets share a key without clashing (UI clarity audit
   * 2, item 3), and so do two default bindings: those were curated to share a chord, split by tab type (the review of
   * #563). `when` clauses are never compared: almost every command has its own.
   */
  clashing(commandId: string, chord?: Chord): string[];
  /** Chords bound to commands that clash, with those commands, for the settings UI (WP 2.7). */
  conflicts(): { chord: string; commandIds: string[] }[];
}

export interface Binding {
  commandId: string;
  spec: KeybindingSpec | undefined;
  /** The applet whose commands it runs among; null or left out: every applet (a suite-wide or global command). */
  scope?: string | null;
}

/**
 * Builds the keymap from the commands' default bindings and `keymap.overrides` (null in an override unbinds). An
 * override with an unparseable spec leaves the command unbound rather than guessing.
 */
export function buildKeymap(
  bindings: Binding[],
  overrides: Record<string, KeybindingSpec | null>,
  platform: Platform,
): Keymap {
  const byCommand = new Map<string, Chord>();
  const byChord = new Map<string, string[]>();
  const scopes = new Map(bindings.map((b) => [b.commandId, b.scope ?? null]));
  /** Each command's default chord id: a command bound to it, by default or by the user, is on its default binding. */
  const defaults = new Map<string, string>();
  const chordOf = (spec: KeybindingSpec | null | undefined): Chord | null => {
    const text = spec ? specFor(spec, platform) : null;
    return text ? parseChord(text, platform) : null;
  };
  /** Whether two commands on chord `id` clash: their applets overlap, and at least one isn't on its default binding. */
  const clash = (a: string, b: string, id: string): boolean => {
    const one = scopes.get(a) ?? null;
    const other = scopes.get(b) ?? null;
    const overlap = one === null || other === null || one === other;
    return overlap && (defaults.get(a) !== id || defaults.get(b) !== id);
  };
  const clashing = (commandId: string, chord: Chord | null = byCommand.get(commandId) ?? null): string[] => {
    if (chord === null) return [];
    const id = chordId(chord);
    return (byChord.get(id) ?? []).filter((other) => other !== commandId && clash(commandId, other, id));
  };
  for (const { commandId, spec } of bindings) {
    const own = chordOf(spec);
    if (own) defaults.set(commandId, chordId(own));
    const chord = Object.hasOwn(overrides, commandId) ? chordOf(overrides[commandId]) : own;
    if (!chord) continue;
    byCommand.set(commandId, chord);
    const id = chordId(chord);
    byChord.set(id, [...(byChord.get(id) ?? []), commandId]);
  }
  return {
    chordFor: (commandId) => byCommand.get(commandId) ?? null,
    commandsFor: (chord) => byChord.get(chordId(chord)) ?? [],
    clashing: (commandId, chord) => clashing(commandId, chord),
    conflicts: () =>
      [...byChord.entries()]
        .map(([chord, ids]) => ({ chord, commandIds: ids.filter((id) => clashing(id).length > 0) }))
        .filter(({ commandIds }) => commandIds.length > 0),
  };
}

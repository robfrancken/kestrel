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

/** An Electron accelerator, e.g. 'CmdOrCtrl+Shift+P' (spec 02 §10, MenuModel). */
export function toAccelerator(c: Chord, platform: Platform): string {
  const parts: string[] = [];
  const mod = platform === 'darwin' ? c.meta : c.ctrl;
  if (mod) parts.push('CmdOrCtrl');
  if (c.ctrl && platform === 'darwin') parts.push('Ctrl');
  if (c.meta && platform !== 'darwin') parts.push('Super');
  if (c.alt) parts.push('Alt');
  if (c.shift) parts.push('Shift');
  parts.push(KEY_NAMES[c.key] === 'Enter' ? 'Return' : keyName(c.key));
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
  if (c.meta) parts.push('Win');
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
   * Commands bound to `chord` (default: the command's own) that clash with the command: both can run at the same
   * moment, so the key runs only the first. Commands of different applets, or of one applet with different `when`
   * clauses, share a key without clashing (UI clarity audit 2, item 3).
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
  /** The command's `when` clause: two different clauses are taken to hold at different times. */
  when?: unknown;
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
  const binding = new Map(bindings.map((b) => [b.commandId, b]));
  /** Whether two commands can both run at once: their applets overlap, and their `when` clauses can't be told apart. */
  const clash = (a: string, b: string): boolean => {
    const one = binding.get(a);
    const other = binding.get(b);
    const scopes =
      (one?.scope ?? null) === null || (other?.scope ?? null) === null || one?.scope === other?.scope;
    const whens = one?.when === undefined || other?.when === undefined || one.when === other.when;
    return scopes && whens;
  };
  const clashing = (commandId: string, chord: Chord | null = byCommand.get(commandId) ?? null): string[] =>
    chord === null
      ? []
      : (byChord.get(chordId(chord)) ?? []).filter((other) => other !== commandId && clash(commandId, other));
  for (const { commandId, spec } of bindings) {
    const effective = Object.hasOwn(overrides, commandId) ? overrides[commandId] : spec;
    const text = effective ? specFor(effective, platform) : null;
    const chord = text ? parseChord(text, platform) : null;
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

import { computed, type ComputedRef } from 'vue';

import { isGlobalChord, type Chord } from '#app/services/keybindings';
import type { Shell } from '#app/shell/shell';
import { EDITOR_KEY_COMMANDS } from './editor-keys';

// WP 10.3 (SQL-16, spec E8): in Vim mode, the chords the app keeps while the editor has focus. They are the chords
// the keyboard dispatch would run a command for there: those of the enabled commands that aren't the editor's own
// keys, after the user's overrides, with Ctrl, Cmd or Alt, or a function key. Vim gets every other chord.

/** The key names CodeMirror uses where the keymap's lower-case ones differ by more than the first letter. */
const KEY_NAMES: Record<string, string> = {
  arrowup: 'ArrowUp',
  arrowdown: 'ArrowDown',
  arrowleft: 'ArrowLeft',
  arrowright: 'ArrowRight',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  ' ': 'Space',
};

/** A chord as a key spec with explicit modifiers ('Ctrl+Shift+Tab', 'Meta+T'), as `<SqlEditor>` reads them. */
export function chordSpec(chord: Chord): string {
  const key = KEY_NAMES[chord.key] ?? chord.key.charAt(0).toUpperCase() + chord.key.slice(1);
  const modifiers = [chord.ctrl && 'Ctrl', chord.meta && 'Meta', chord.alt && 'Alt', chord.shift && 'Shift'];
  return [...modifiers.filter((modifier) => modifier !== false), key].join('+');
}

/** The key specs reserved for the app now, sorted. Follows the keymap, its overrides and the context keys. */
export function reservedKeys(shell: Pick<Shell, 'keymap' | 'commands' | 'registry'>): ComputedRef<string[]> {
  return computed(() => {
    const keymap = shell.keymap.value;
    const specs = new Set<string>();
    for (const command of shell.registry.commands.values()) {
      if (command.editorKey === true || Object.hasOwn(EDITOR_KEY_COMMANDS, command.id)) continue;
      if (!shell.commands.enabled(command.id)) continue;
      const chord = keymap.chordFor(command.id);
      if (chord && isGlobalChord(chord)) specs.add(chordSpec(chord));
    }
    return [...specs].sort();
  });
}

import type { ContextKeys } from '../shell/types';
import type { CommandRegistry } from './commands';
import { chordFromEvent, isGlobalChord, type Keymap } from './keybindings';

// Keyboard dispatch (WP 0.4 item 6). Typing in an input or an editor never triggers single-key bindings; chords
// with Ctrl, Cmd or Alt, and function keys, work everywhere. Editor-internal keys (`editorKey`) belong to the SQL
// editor and are never dispatched here.

const MODIFIER_KEYS = new Set(['shift', 'control', 'meta', 'alt', 'os']);

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

export function installKeyboard(
  root: Pick<Document, 'addEventListener' | 'removeEventListener'>,
  deps: { keymap: () => Keymap; commands: CommandRegistry; context: ContextKeys },
): () => void {
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || MODIFIER_KEYS.has(event.key.toLowerCase())) return;
    const chord = chordFromEvent(event);
    const id = deps
      .keymap()
      .commandsFor(chord)
      .find(
        (candidate) => deps.commands.enabled(candidate) && deps.commands.get(candidate)?.editorKey !== true,
      );
    if (id === undefined) return;
    const typing = isTypingTarget(event.target) || deps.context.focus === 'editor';
    if (typing && !isGlobalChord(chord)) return;
    // AltGr arrives as Ctrl+Alt on Windows and Linux; while typing it produces a character, not a shortcut.
    if (typing && event.getModifierState?.('AltGraph')) return;
    event.preventDefault();
    void deps.commands.run(id, undefined, 'keybinding').catch(() => undefined);
  };
  root.addEventListener('keydown', onKeyDown);
  return () => root.removeEventListener('keydown', onKeyDown);
}

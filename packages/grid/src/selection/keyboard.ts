import type { Motion } from './model';

// The grid's keys (03 §7.2, WP 1.9 item 5) as plain data, so the map is testable without a DOM. Mod is ⌘ on
// macOS and Ctrl elsewhere; a key with Alt or the other platform's modifier is never a grid key, so app
// shortcuts such as Ctrl+Tab and ⌘↩ pass through.

export type Platform = 'mac' | 'other';

export interface KeyInput {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}

export type GridKeyAction =
  | { type: 'move'; motion: Motion; extend: boolean }
  | { type: 'select-all' }
  | { type: 'copy' }
  | { type: 'paste' }
  /** Enter or F2: edit the active cell. */
  | { type: 'edit' }
  /** A printable key: start editing the active cell with that character. */
  | { type: 'type'; text: string }
  | { type: 'escape' }
  /** Delete or Backspace: delete whole selected rows, or clear the selected cells. */
  | { type: 'delete' }
  /** Space: row detail. */
  | { type: 'open-cell' }
  /** Shift+F10. (The context-menu key fires a native contextmenu event at the focused grid instead.) */
  | { type: 'context-menu' };

export function detectPlatform(): Platform {
  if (typeof navigator === 'undefined') return 'other';
  return /mac|iphone|ipad/i.test(navigator.platform) ? 'mac' : 'other';
}

/** Whether a pointer or key event carries the platform's Mod key. */
export function hasMod(event: Pick<KeyInput, 'ctrlKey' | 'metaKey'>, platform: Platform): boolean {
  return platform === 'mac' ? event.metaKey : event.ctrlKey;
}

const ARROWS: Record<string, [rows: number, cols: number]> = {
  ArrowUp: [-1, 0],
  ArrowDown: [1, 0],
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1],
};

export function gridKeyAction(event: KeyInput, platform: Platform): GridKeyAction | null {
  const mod = hasMod(event, platform);
  const foreign = platform === 'mac' ? event.ctrlKey : event.metaKey;
  if (event.altKey || foreign) return null;
  const shift = event.shiftKey;
  const move = (motion: Motion, extend = shift): GridKeyAction => ({ type: 'move', motion, extend });

  const arrow = ARROWS[event.key];
  if (arrow) {
    const [rows, cols] = arrow;
    return move(mod ? { kind: 'edge', rows, cols } : { kind: 'step', rows, cols });
  }
  switch (event.key) {
    case 'PageUp':
    case 'PageDown':
      return mod ? null : move({ kind: 'page', pages: event.key === 'PageUp' ? -1 : 1 });
    case 'Home':
      return move(mod ? { kind: 'first' } : { kind: 'home' });
    case 'End':
      return move(mod ? { kind: 'last' } : { kind: 'end' });
    case 'Tab':
      return mod ? null : move({ kind: 'tab', forward: !shift }, false);
    case 'Enter':
    case 'F2':
      return mod || shift ? null : { type: 'edit' };
    case 'Escape':
      return mod ? null : { type: 'escape' };
    case 'Delete':
    case 'Backspace':
      return mod ? null : { type: 'delete' };
    case ' ':
      return mod || shift ? null : { type: 'open-cell' };
    case 'F10':
      return shift && !mod ? { type: 'context-menu' } : null;
  }
  // One printable character (Shift allowed, for capitals) starts an edit; named keys are longer than one.
  if (!mod && [...event.key].length === 1) return { type: 'type', text: event.key };
  if (!mod || shift) return null;
  switch (event.key.toLowerCase()) {
    case 'a':
      return { type: 'select-all' };
    case 'c':
      return { type: 'copy' };
    case 'v':
      return { type: 'paste' };
  }
  return null;
}

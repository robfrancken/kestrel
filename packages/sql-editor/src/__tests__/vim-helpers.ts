import type { EditorView } from '@codemirror/view';
import { getCM } from '@replit/codemirror-vim';
import { expect, vi } from 'vitest';

import { mountEditor, type EditorProps } from './helpers';

// Vim mode's test helpers, shared by vim.test.ts (Windows and Linux) and vim.mac.test.ts (macOS).

/** Mounts an editor and waits for Vim to load when it asks for it. */
export async function mountVim(props: Partial<EditorProps> = {}): ReturnType<typeof mountEditor> {
  const mounted = await mountEditor({ keyBindings: 'vim', ...props });
  await vimReady(mounted.view);
  return mounted;
}

export async function vimReady(view: EditorView): Promise<void> {
  await vi.waitFor(() => expect(getCM(view)?.state.vim).toBeTruthy());
}

export const mode = (view: EditorView): string => {
  const vim = getCM(view)?.state.vim;
  if (!vim) return 'off';
  return vim.insertMode
    ? 'insert'
    : vim.visualMode
      ? vim.visualBlock
        ? 'visual block'
        : 'visual'
      : 'normal';
};

/** A keydown on the editor's content, as the keyboard sends it: CodeMirror's handlers, Vim's among them, see it. */
export function keydown(view: EditorView, key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key,
    keyCode: /^[a-z]$/i.test(key) ? key.toUpperCase().charCodeAt(0) : key === 'Enter' ? 13 : 0,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  view.contentDOM.dispatchEvent(event);
  return event;
}

/** Types Vim keys one at a time ('dd', 'yyp'). */
export function keys(view: EditorView, sequence: string): void {
  for (const key of sequence) keydown(view, key);
}

export const ctrl = (view: EditorView, key: string, init: KeyboardEventInit = {}): KeyboardEvent =>
  keydown(view, key, { ctrlKey: true, ...init });

/** Runs an ex command through Vim's command line: `:`, the text, Enter. */
export function ex(view: EditorView, command: string): void {
  keydown(view, ':');
  const input = view.dom.querySelector<HTMLInputElement>('.cm-vim-panel input');
  if (!input) throw new Error('No Vim command line');
  input.value = command;
  input.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }),
  );
}

export const statusLine = (view: EditorView): HTMLElement | null =>
  view.dom.querySelector<HTMLElement>('[data-testid="sql-editor.vimStatus"]');

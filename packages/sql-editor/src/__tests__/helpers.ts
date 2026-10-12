import { EditorView, runScopeHandlers } from '@codemirror/view';
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { afterEach } from 'vitest';

import type { SqlEditorApi } from '../api';
import SqlEditorImpl from '../SqlEditorImpl.vue';
import type { EditorSettings } from '../types';

// Every editor a test mounts is unmounted after it, so its plugins' timers (the current-statement debounce) can't
// fire into a torn-down window and fail a later test with an unhandled error.
enableAutoUnmount(afterEach);

export const SETTINGS: EditorSettings = {
  fontFamily: '',
  fontSize: 13,
  tabSize: 2,
  lineNumbers: true,
  wordWrap: false,
  autocomplete: true,
};

export type EditorProps = InstanceType<typeof SqlEditorImpl>['$props'];
export type EditorWrapper = VueWrapper<InstanceType<typeof SqlEditorImpl>>;

/** Mounts the implementation (not the lazy wrapper) and returns it with its CodeMirror view. */
export async function mountEditor(
  props: Partial<EditorProps> = {},
): Promise<{ wrapper: EditorWrapper; view: EditorView }> {
  const wrapper = mount(SqlEditorImpl, {
    props: { modelValue: '', dialect: 'postgres', settings: SETTINGS, ...props },
    attachTo: document.body,
  });
  await flushPromises();
  return { wrapper, view: viewOf(wrapper) };
}

export function viewOf(root: VueWrapper | ParentNode): EditorView {
  const dom = ('element' in root ? (root.element as Element) : root).querySelector('.cm-editor');
  const view = dom instanceof HTMLElement ? EditorView.findFromDOM(dom) : null;
  if (!view) throw new Error('No CodeMirror view in the component');
  return view;
}

/** Types text at the main cursor as a user would (an `input.type` transaction). */
export function typeText(view: EditorView, text: string): void {
  const { from, to } = view.state.selection.main;
  view.dispatch({
    changes: { from, to, insert: text },
    selection: { anchor: from + text.length },
    userEvent: 'input.type',
  });
}

/** The component's exposed methods (typed through the API interface, which ESLint can resolve). */
export const apiOf = (wrapper: EditorWrapper): SqlEditorApi => wrapper.vm as unknown as SqlEditorApi;

/** Presses a key in the editor as CodeMirror's keymap sees it ('Mod' is Ctrl outside macOS, as in happy-dom). */
export function press(
  view: EditorView,
  key: string,
  modifiers: { mod?: boolean; shift?: boolean; alt?: boolean; keyCode?: number } = {},
): boolean {
  const isMac = /Mac/.test(navigator.platform);
  const event = new KeyboardEvent('keydown', {
    key,
    ctrlKey: !!modifiers.mod && !isMac,
    metaKey: !!modifiers.mod && isMac,
    shiftKey: !!modifiers.shift,
    altKey: !!modifiers.alt,
    // CodeMirror falls back to the key code for letters typed with modifiers (Alt changes `key` on macOS).
    keyCode: modifiers.keyCode ?? (/^[a-z]$/i.test(key) ? key.toUpperCase().charCodeAt(0) : 0),
    bubbles: true,
    cancelable: true,
  });
  return press.raw(view, event);
}

/** Dispatches a ready-made keydown to the editor's keymap. */
press.raw = (view: EditorView, event: KeyboardEvent): boolean => runScopeHandlers(view, event, 'editor');

import { completionStatus, startCompletion } from '@codemirror/autocomplete';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it } from 'vitest';

import { baseExtensions, settingsExtensions, type PhpEditorSettings } from '../extensions';

// The PHP editor's completions (as #784 does for the SQL editor): Run right after typing takes the focus while the
// list is still on its way. It must not open later over an editor nobody is in, and cover it when the focus comes back.

const SETTINGS: PhpEditorSettings = {
  fontFamily: '',
  fontSize: 13,
  tabSize: 4,
  lineNumbers: true,
  wordWrap: false,
  autocomplete: true,
};

const views: EditorView[] = [];
afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
  document.body.innerHTML = '';
});

function editor(doc: string): EditorView {
  const parent = document.createElement('div');
  document.body.append(parent);
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [baseExtensions(), settingsExtensions(SETTINGS, () => ['App\\Models\\User'])],
    }),
  });
  views.push(view);
  return view;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

describe('the PHP editor’s completions', () => {
  it('drops a pending completion when the editor loses the focus', async () => {
    const shown = editor('Us');
    startCompletion(shown);
    await settle();
    expect(completionStatus(shown.state)).toBe('active');

    const left = editor('Us');
    startCompletion(left);
    expect(completionStatus(left.state)).toBe('pending');
    left.contentDOM.dispatchEvent(new FocusEvent('blur'));
    await settle();
    expect(completionStatus(left.state)).toBeNull();
    expect(document.querySelector('.cm-tooltip-autocomplete')?.closest('.cm-editor')).not.toBe(left.dom);
  });
});

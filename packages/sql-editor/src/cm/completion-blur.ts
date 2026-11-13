import { closeCompletion, completionStatus } from '@codemirror/autocomplete';
import { EditorView } from '@codemirror/view';

/**
 * CodeMirror closes the completion list on blur only once it shows. A request still on its way when the editor loses
 * the focus (Mod+Enter right after typing opens the values dialog; Run in the code applet's PHP editor) would open the
 * list over an editor nobody is in, where it stays and covers the text once the focus comes back. Closing it on blur
 * drops the request too. Add it beside `autocompletion()`. It sits in a module of its own, importing only these two
 * CodeMirror packages and marked pure, so `@suite/sql-editor`'s index can export it without pulling the editor into
 * the bundle of a page that doesn't use it.
 */
export const dropPendingCompletionOnBlur = /*#__PURE__*/ EditorView.domEventHandlers({
  blur: (_event, view) => {
    if (completionStatus(view.state) === 'pending') closeCompletion(view);
  },
});

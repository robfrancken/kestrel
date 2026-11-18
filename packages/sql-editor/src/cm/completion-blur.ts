import { closeCompletion, completionStatus } from '@codemirror/autocomplete';
import { EditorView } from '@codemirror/view';

/**
 * CodeMirror closes the completion list on blur only once it shows. A request still on its way when the editor loses
 * the focus (Mod+Enter right after typing opens the values dialog; Run in the code applet's PHP editor) would open the
 * list over an editor nobody is in, where it stays and covers the text once the focus comes back. Closing it on blur
 * drops the request too. Add it beside `autocompletion()`. The code applet's PHP editor imports it from the
 * `@suite/sql-editor/completion-blur` subpath, never from the index: the index's entry chunk stays free of CodeMirror
 * (spec 03 §12, `bundle.test.ts`), and a pure annotation alone doesn't keep an exported value out of it.
 */
export const dropPendingCompletionOnBlur = /*#__PURE__*/ EditorView.domEventHandlers({
  blur: (_event, view) => {
    if (completionStatus(view.state) === 'pending') closeCompletion(view);
  },
});

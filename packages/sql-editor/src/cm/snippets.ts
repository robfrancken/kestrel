import {
  snippet,
  snippetCompletion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import { Facet } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

import type { EditorSnippet } from '../api';
import { completionTargetAt } from './completion/source';

// Snippets (WP 5.13, plan §2.10): the host's snippets offered in completion by their prefix, and inserted with
// CodeMirror's snippet(), whose fields are the tab stops: Tab and Shift+Tab move between them, Escape leaves them.

/** The host's snippets (the `snippets` prop); the last one given wins. */
export const snippetsFacet = Facet.define<readonly EditorSnippet[], readonly EditorSnippet[]>({
  combine: (values) => values.at(-1) ?? [],
});

/** What a prefix can be (SNIPPET_PREFIX_PATTERN in contracts): the word before the cursor, hyphens included. */
const TYPED_PREFIX = /[A-Za-z_][\w-]*/;

/**
 * Offers the snippets whose prefix starts with the word before the cursor, ignoring case; every snippet when asked
 * explicitly with nothing typed. Nothing inside a string or a comment, as the SQL source decides.
 */
export function snippetSource(context: CompletionContext): CompletionResult | null {
  const snippets = context.state.facet(snippetsFacet);
  if (snippets.length === 0 || completionTargetAt(context) === null) return null;
  const word = context.matchBefore(TYPED_PREFIX);
  if (!word && !context.explicit) return null;
  const typed = word?.text.toLowerCase() ?? '';
  const options = snippets
    .filter((one) => one.prefix.toLowerCase().startsWith(typed))
    .map((one) =>
      snippetCompletion(one.body, {
        label: one.prefix,
        detail: one.name,
        ...(one.description ? { info: one.description } : {}),
        type: 'text',
      }),
    );
  return options.length === 0 ? null : { from: word?.from ?? context.pos, options, filter: false };
}

/** Focuses the editor and inserts snippet text over the main selection, selecting its first field, in one undoable step. */
export function insertSnippet(view: EditorView, body: string): void {
  view.focus();
  const { from, to } = view.state.selection.main;
  snippet(body)(view, null, from, to);
}

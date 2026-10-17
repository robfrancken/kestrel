import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete';

import { PHP_FUNCTIONS, PHP_KEYWORDS } from './php-builtins';

// The PHP editor's completions (run-code design §6 "Editor"): keywords, built-in functions and the Project's classes
// (code.classNames). A class completes to its short name, as the runner aliases them, with its namespace as detail.
// Only types come from CodeMirror here, so this file stays out of the editor's lazy chunk's way.

const MAX = 200;

export function completionsFor(prefix: string, classNames: readonly string[]): Completion[] {
  const typed = prefix.toLowerCase();
  const matches = (label: string): boolean => label.toLowerCase().startsWith(typed);
  const found: Completion[] = [
    ...PHP_KEYWORDS.filter(matches).map((label): Completion => ({ label, type: 'keyword' })),
    ...PHP_FUNCTIONS.filter(matches).map((label): Completion => ({ label, type: 'function' })),
  ];
  for (const name of classNames) {
    const short = name.slice(name.lastIndexOf('\\') + 1);
    if (matches(short)) found.push({ label: short, detail: name, type: 'class' });
  }
  return found.slice(0, MAX);
}

/** A CodeMirror completion source over the word before the cursor; `classNames` is read on every request. */
export function phpCompletionSource(classNames: () => readonly string[]) {
  return (context: CompletionContext): CompletionResult | null => {
    const word = context.matchBefore(/[A-Za-z_][\w]*/);
    if (!word || (word.from === word.to && !context.explicit)) return null;
    return { from: word.from, options: completionsFor(word.text, classNames()), validFor: /^\w*$/ };
  };
}

import type { Snippet } from '@suite/contracts';
import type { EditorSnippet } from '@suite/sql-editor';

// Snippets in a query tab's completion (WP 5.13 plan §2.10): those with a prefix, for every connection or for the tab's
// own, read from the setting snippets.library. Where both scopes have one prefix (compared without case, as completion
// matches it), the connection's wins. The snippets feature edits the library; this feature only reads it.

export function completionSnippets(
  library: readonly Snippet[],
  connectionId: string | null,
): EditorSnippet[] {
  const byPrefix = new Map<string, Snippet>();
  for (const snippet of library) {
    if (snippet.prefix === null) continue;
    if (snippet.connectionId !== null && snippet.connectionId !== connectionId) continue;
    const key = snippet.prefix.toLowerCase();
    if (snippet.connectionId !== null || !byPrefix.has(key)) byPrefix.set(key, snippet);
  }
  return [...byPrefix.values()].map(({ prefix, name, body, description }) => ({
    prefix: prefix ?? '',
    name,
    body,
    ...(description ? { description } : {}),
  }));
}

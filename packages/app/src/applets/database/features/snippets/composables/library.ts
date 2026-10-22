import {
  SNIPPET_BODY_MAX,
  SNIPPET_DESCRIPTION_MAX,
  SNIPPET_NAME_MAX,
  SNIPPET_PREFIX_PATTERN,
  SNIPPETS_MAX,
  SNIPPETS_TOTAL_BODY_MAX,
  type Snippet,
  type SnippetFileEntry,
} from '@suite/contracts';

// The snippets library's rules (WP 5.13 plan §2.9): one list in the setting snippets.library, each snippet for every
// connection (connectionId null) or one. A prefix is unique per scope, without case, as the editor's completion
// matches it; the library holds at most SNIPPETS_MAX snippets and SNIPPETS_TOTAL_BODY_MAX characters of bodies.
// The contract's SnippetLibrarySchema enforces the same when the setting is written.

export type UpsertError = 'prefixTaken' | 'full' | 'tooLarge';

const byName = (a: Snippet, b: Snippet): number =>
  a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id);

const totalBody = (library: readonly Snippet[]): number =>
  library.reduce((sum, snippet) => sum + snippet.body.length, 0);

/** The scoped key a prefix must be unique under. */
const scopedPrefix = (connectionId: string | null, prefix: string): string =>
  JSON.stringify([connectionId, prefix.toLowerCase()]);

/**
 * What the panel lists for a connection: its own snippets and those for every connection, each by name. Snippets for
 * other connections, including deleted ones, aren't shown; they still count toward the caps and stay in the setting.
 */
export function visibleSnippets(
  library: readonly Snippet[],
  connectionId: string | null,
): { connection: Snippet[]; global: Snippet[] } {
  return {
    connection:
      connectionId === null ? [] : library.filter((s) => s.connectionId === connectionId).sort(byName),
    global: library.filter((s) => s.connectionId === null).sort(byName),
  };
}

/** The snippets whose name, prefix or description holds `query`, ignoring case; all of them for a blank query. */
export function filterSnippets(snippets: readonly Snippet[], query: string): Snippet[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return [...snippets];
  return snippets.filter((s) =>
    [s.name, s.prefix ?? '', s.description].some((text) => text.toLowerCase().includes(needle)),
  );
}

/** Adds `snippet`, or replaces the one with its id, unless that breaks a rule of the library. */
export function upsertSnippet(
  library: readonly Snippet[],
  snippet: Snippet,
): { ok: true; library: Snippet[] } | { ok: false; error: UpsertError } {
  const others = library.filter((s) => s.id !== snippet.id);
  const key = snippet.prefix === null ? null : scopedPrefix(snippet.connectionId, snippet.prefix);
  if (key !== null && others.some((s) => s.prefix !== null && scopedPrefix(s.connectionId, s.prefix) === key))
    return { ok: false, error: 'prefixTaken' };
  const exists = others.length < library.length;
  if (!exists && library.length >= SNIPPETS_MAX) return { ok: false, error: 'full' };
  if (totalBody(others) + snippet.body.length > SNIPPETS_TOTAL_BODY_MAX)
    return { ok: false, error: 'tooLarge' };
  return {
    ok: true,
    library: exists ? library.map((s) => (s.id === snippet.id ? snippet : s)) : [...library, snippet],
  };
}

export function removeSnippet(library: readonly Snippet[], id: string): Snippet[] {
  return library.filter((s) => s.id !== id);
}

/**
 * Adds a file's entries to one scope (`connectionId`, or null for every connection). An entry is skipped when its
 * prefix is taken in that scope (by the library or an earlier entry), or when the library is full or its bodies would
 * pass the cap. The entries were validated by snippets.readFile; their text is only stored, never run.
 */
export function mergeImported(
  library: readonly Snippet[],
  entries: readonly SnippetFileEntry[],
  connectionId: string | null,
  newId: () => string,
): { library: Snippet[]; added: number; skipped: number } {
  const next = [...library];
  const taken = new Set(
    library.flatMap((s) => (s.prefix === null ? [] : [scopedPrefix(s.connectionId, s.prefix)])),
  );
  let total = totalBody(library);
  let added = 0;
  for (const { name, prefix, description, body } of entries) {
    const key = prefix === null ? null : scopedPrefix(connectionId, prefix);
    if (
      (key !== null && taken.has(key)) ||
      next.length >= SNIPPETS_MAX ||
      total + body.length > SNIPPETS_TOTAL_BODY_MAX
    )
      continue;
    if (key !== null) taken.add(key);
    total += body.length;
    next.push({ name, prefix, description, body, id: newId(), connectionId });
    added++;
  }
  return { library: next, added, skipped: entries.length - added };
}

/** What the dialog edits: the prefix as typed ('' = none). */
export interface SnippetDraft {
  name: string;
  prefix: string;
  description: string;
  body: string;
}

export type DraftError =
  'nameRequired' | 'nameTooLong' | 'prefixInvalid' | 'aboutTooLong' | 'bodyRequired' | 'bodyTooLong';

/** Each field the contract's SnippetFileEntrySchema would refuse, with why; {} for a valid draft. */
export function draftErrors(draft: SnippetDraft): Partial<Record<keyof SnippetDraft, DraftError>> {
  const errors: Partial<Record<keyof SnippetDraft, DraftError>> = {};
  if (draft.name.trim() === '') errors.name = 'nameRequired';
  else if (draft.name.length > SNIPPET_NAME_MAX) errors.name = 'nameTooLong';
  if (draft.prefix !== '' && !SNIPPET_PREFIX_PATTERN.test(draft.prefix)) errors.prefix = 'prefixInvalid';
  if (draft.description.length > SNIPPET_DESCRIPTION_MAX) errors.description = 'aboutTooLong';
  if (draft.body === '') errors.body = 'bodyRequired';
  else if (draft.body.length > SNIPPET_BODY_MAX) errors.body = 'bodyTooLong';
  return errors;
}

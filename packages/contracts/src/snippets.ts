import { z } from 'zod';

import { suiteError } from './errors';

// WP 5.13: the snippets library and snippet files. The library is one setting, `snippets.library` (settings.ts); the
// core only reads and writes snippet files (snippets.readFile, .writeFile) at a path the user chose. A body is
// CodeMirror snippet text: `${1:placeholder}` and `${name}` are tab stops, `\{` and `\}` literal braces. Bodies are
// stored and inserted as text, never run.

/** Snippets in the library, and entries snippets.readFile keeps from one file. */
export const SNIPPETS_MAX = 500;
export const SNIPPET_NAME_MAX = 100;
export const SNIPPET_DESCRIPTION_MAX = 500;
/** One body, in UTF-16 code units. */
export const SNIPPET_BODY_MAX = 16_384;
/** Every body of the library together, in UTF-16 code units. */
export const SNIPPETS_TOTAL_BODY_MAX = 1_048_576;
/** A snippet file's size in UTF-8 bytes: room for a full library whose JSON escapes take six bytes a character. */
export const SNIPPET_FILE_MAX_BYTES = 8 * 1024 * 1024;
/** A completion trigger: what the user types in the editor. */
export const SNIPPET_PREFIX_PATTERN = /^[A-Za-z_][A-Za-z0-9_-]{0,31}$/;

/**
 * `data.reason` of INVALID_INPUT from snippets.readFile and .writeFile: a path not chosen in main's open or save dialog
 * with `grant` (`notChosen`), text that isn't a snippet file (`invalidFile`, with `data.line` when known), or a file
 * over SNIPPET_FILE_MAX_BYTES (`tooLarge`).
 */
export const SNIPPET_FILE_INVALID_REASONS = ['notChosen', 'invalidFile', 'tooLarge'] as const;
export type SnippetFileInvalidReason = (typeof SNIPPET_FILE_INVALID_REASONS)[number];

/** A snippet as a file holds it: no id, and no connection (ids are this computer's). */
export interface SnippetFileEntry {
  /** 1–100 characters, not blank. */
  name: string;
  /** The completion trigger (SNIPPET_PREFIX_PATTERN); null = from the panel only. */
  prefix: string | null;
  /** At most 500 characters; '' = none. */
  description: string;
  /** 1–16,384 characters of CodeMirror snippet text. */
  body: string;
}

/** A snippet in the library. */
export interface Snippet extends SnippetFileEntry {
  /** UUIDv7, made by the app. */
  id: string;
  /** null = every connection; otherwise the one connection it is offered on. */
  connectionId: string | null;
}

/** A snippet file: what snippets.writeFile writes and snippets.readFile reads. */
export interface SnippetFile {
  version: 1;
  snippets: SnippetFileEntry[];
}

/** snippets.readFile's result: the entries that fit, and how many didn't. */
export interface SnippetFileRead {
  snippets: SnippetFileEntry[];
  skipped: number;
}

export const SnippetFileEntrySchema = z.object({
  name: z
    .string()
    .min(1)
    .max(SNIPPET_NAME_MAX)
    .refine((name) => name.trim() !== '', 'A name needs more than spaces'),
  prefix: z.string().regex(SNIPPET_PREFIX_PATTERN).nullable(),
  description: z.string().max(SNIPPET_DESCRIPTION_MAX),
  body: z.string().min(1).max(SNIPPET_BODY_MAX),
});

export const SnippetSchema = SnippetFileEntrySchema.extend({
  id: z.string().min(1).max(64),
  connectionId: z.string().min(1).nullable(),
});

const totalBody = (snippets: readonly SnippetFileEntry[]): number =>
  snippets.reduce((sum, snippet) => sum + snippet.body.length, 0);

const TOTAL_BODY_MESSAGE = `The bodies take more than ${SNIPPETS_TOTAL_BODY_MAX} characters together`;

/** Entries for a file: at most SNIPPETS_MAX, their bodies within SNIPPETS_TOTAL_BODY_MAX together. */
export const SnippetFileEntryListSchema = z
  .array(SnippetFileEntrySchema)
  .max(SNIPPETS_MAX)
  .refine((snippets) => totalBody(snippets) <= SNIPPETS_TOTAL_BODY_MAX, TOTAL_BODY_MESSAGE);

export const SnippetFileSchema = z.object({
  version: z.literal(1),
  snippets: z.array(SnippetFileEntrySchema),
});

export const SnippetFileReadSchema = z.object({
  snippets: SnippetFileEntryListSchema,
  skipped: z.number().int().nonnegative(),
});

/**
 * The setting `snippets.library`: at most SNIPPETS_MAX snippets with unique ids, one prefix per scope (all connections,
 * or one connection; compared without case, as completion matches), and every body within SNIPPETS_TOTAL_BODY_MAX.
 * A connection's snippet may share a prefix with an all-connections one; the connection's wins in completion.
 */
export const SnippetLibrarySchema = z
  .array(SnippetSchema)
  .max(SNIPPETS_MAX)
  .superRefine((snippets, ctx) => {
    const ids = new Set<string>();
    const prefixes = new Set<string>();
    snippets.forEach((snippet, index) => {
      if (ids.has(snippet.id))
        ctx.addIssue({ code: 'custom', message: 'Two snippets have one id', path: [index, 'id'] });
      ids.add(snippet.id);
      if (snippet.prefix === null) return;
      const scoped = JSON.stringify([snippet.connectionId, snippet.prefix.toLowerCase()]);
      if (prefixes.has(scoped))
        ctx.addIssue({ code: 'custom', message: 'Two snippets have one prefix', path: [index, 'prefix'] });
      prefixes.add(scoped);
    });
    if (totalBody(snippets) > SNIPPETS_TOTAL_BODY_MAX)
      ctx.addIssue({ code: 'custom', message: TOTAL_BODY_MESSAGE });
  });

const invalidFile = (message: string, line: number | null = null) =>
  suiteError('INVALID_INPUT', message, {
    data: line === null ? { reason: 'invalidFile' } : { reason: 'invalidFile', line },
  });

/** The 1-based line of a JSON.parse error, when V8 names its line or position. */
function errorLine(error: unknown, text: string): number | null {
  const message = error instanceof Error ? error.message : '';
  const line = /\(line (\d+) column \d+\)/.exec(message);
  if (line) return Number(line[1]);
  const position = /at position (\d+)/.exec(message);
  return position ? text.slice(0, Number(position[1])).split('\n').length : null;
}

/**
 * Reads a snippet file's text, as snippets.readFile does. Entries that don't fit (an invalid entry, past SNIPPETS_MAX,
 * or a body past SNIPPETS_TOTAL_BODY_MAX in all) are skipped and counted; keys other than an entry's own are dropped.
 * INVALID_INPUT `tooLarge` over SNIPPET_FILE_MAX_BYTES, `invalidFile` for text that isn't a snippet file. Messages
 * never quote the file.
 */
export function parseSnippetFile(text: string): SnippetFileRead {
  if (new TextEncoder().encode(text).length > SNIPPET_FILE_MAX_BYTES)
    throw suiteError('INVALID_INPUT', 'The snippet file is larger than 8 MB', {
      data: { reason: 'tooLarge' },
    });
  const json = text.replace(/^\uFEFF/, '');
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch (error) {
    throw invalidFile('The snippet file is not valid JSON', errorLine(error, json));
  }
  const file = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  if (file?.['version'] !== 1 || !Array.isArray(file['snippets']))
    throw invalidFile('This is not a snippet file: it needs "version": 1 and a "snippets" list');
  const snippets: SnippetFileEntry[] = [];
  let skipped = 0;
  let total = 0;
  for (const item of file['snippets'] as unknown[]) {
    const entry = SnippetFileEntrySchema.safeParse(item);
    if (
      !entry.success ||
      snippets.length >= SNIPPETS_MAX ||
      total + entry.data.body.length > SNIPPETS_TOTAL_BODY_MAX
    ) {
      skipped++;
      continue;
    }
    total += entry.data.body.length;
    snippets.push(entry.data);
  }
  return { snippets, skipped };
}

/** A snippet file's text, as snippets.writeFile writes it: no ids or connections, two-space JSON, a last newline. */
export function serializeSnippetFile(entries: readonly SnippetFileEntry[]): string {
  const file: SnippetFile = {
    version: 1,
    snippets: entries.map(({ name, prefix, description, body }) => ({ name, prefix, description, body })),
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

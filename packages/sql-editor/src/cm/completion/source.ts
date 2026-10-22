import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete';
import { Facet } from '@codemirror/state';
import type { CompletionSchema } from '@suite/contracts';
import {
  quoteIdentifier,
  quoteName,
  resolveSources,
  statementAt,
  type SqlDialect,
  type TableSource,
} from '@suite/sql-tools';

import type { SchemaProvider } from '#sql-editor/types';
import { statementAtOffset } from '../current-statement';
import { sqlDialect } from '../dialects';
import { clauseAt, completionTarget, type Clause, type CompletionTarget } from './aliases';
import { keywordsFor } from './keywords';
import { fuzzySpan, matchTier } from './ranking';

// The completion source (WP 1.10 item 5): keywords, schemas, tables, columns and functions from the host's
// SchemaProvider, aware of the statement's sources and aliases, ranked and quoted for the dialect.

/** The host's schema provider (the `schemaProvider` prop). */
export const schemaProviderFacet = Facet.define<SchemaProvider | undefined, SchemaProvider | null>({
  combine: (values) => values.find((value) => value !== undefined) ?? null,
});

type Table = CompletionSchema['tables'][number];
type Column = { name: string; dataType: string };

/** Clauses where the statement's own columns come first. */
const COLUMN_CLAUSES = new Set<Clause | null>(['select', 'where', 'on', 'group by', 'order by', 'set']);

/** Columns fetched on demand, per provider and table, so typing doesn't ask again. */
const columnCache = new WeakMap<SchemaProvider, Map<string, Promise<Column[]>>>();

function columnsOf(provider: SchemaProvider | null, table: Table): Promise<Column[]> {
  if (table.columns) return Promise.resolve(table.columns);
  if (!provider) return Promise.resolve([]);
  let byTable = columnCache.get(provider);
  if (!byTable) columnCache.set(provider, (byTable = new Map<string, Promise<Column[]>>()));
  const key = JSON.stringify([table.schema, table.name]);
  let found = byTable.get(key);
  if (!found) {
    const map = byTable;
    found = provider.columns(table.schema, table.name).catch(() => {
      map.delete(key);
      return [];
    });
    byTable.set(key, found);
  }
  return found;
}

const same = (a: string, b: string): boolean => a === b || a.toLowerCase() === b.toLowerCase();

/** The table a reference names: exact case first, the default schema first when none is given. */
function findTable(schema: CompletionSchema, schemaName: string | null, name: string): Table | null {
  const candidates = schema.tables.filter(
    (table) =>
      same(table.name, name) &&
      (schemaName === null || (table.schema !== null && same(table.schema, schemaName))),
  );
  const score = (table: Table): number =>
    (table.name === name ? 2 : 0) + (schemaName === null && table.schema === schema.defaultSchema ? 1 : 0);
  return candidates.sort((a, b) => score(b) - score(a))[0] ?? null;
}

interface Candidate {
  label: string;
  /** The text inserted, when it differs from the label. */
  apply: string;
  type: string;
  detail?: string;
  /** Lower comes first among equally good matches. */
  category: number;
}

async function loadSchema(provider: SchemaProvider | null): Promise<CompletionSchema | null> {
  if (!provider) return null;
  try {
    return await provider.load();
  } catch {
    return null;
  }
}

/** The text of the statement around `pos` and where it starts. */
function statementText(context: CompletionContext, dialect: SqlDialect): { text: string; base: number } {
  const { state, pos } = context;
  const found = context.view
    ? statementAtOffset(context.view, pos)
    : statementAt(state.doc.toString(), pos, dialect);
  // statementAt also returns the statement when the cursor is after it on its line; past its `;`, a new one starts.
  if (found && found.start <= pos && !state.sliceDoc(found.end, pos).includes(';')) {
    return { text: state.doc.sliceString(found.start, Math.max(found.end, pos)), base: found.start };
  }
  return { text: '', base: pos };
}

/**
 * What completion would replace at the cursor, in the statement around it: null inside a string, a comment or a
 * number. Shared with the snippet source (snippets.ts).
 */
export function completionTargetAt(
  context: CompletionContext,
): { target: CompletionTarget; text: string; base: number } | null {
  const dialect = context.state.facet(sqlDialect);
  const { text, base } = statementText(context, dialect);
  const target = completionTarget(text, context.pos - base, dialect);
  return target ? { target, text, base } : null;
}

export async function sqlCompletionSource(context: CompletionContext): Promise<CompletionResult | null> {
  const { state, pos } = context;
  const dialect = state.facet(sqlDialect);
  const provider = state.facet(schemaProviderFacet);
  const found = completionTargetAt(context);
  if (!found) return null;
  const { target, text, base } = found;
  if (!context.explicit && !target.typed && !target.quote && target.qualifier.length === 0) return null;

  const schema = await loadSchema(provider);
  if (context.aborted) return null;
  const quote = (name: string): string =>
    target.quote ? quoteIdentifier(name, dialect) : quoteName(name, dialect);
  const sources = resolveSources(text, dialect);
  const candidates: Candidate[] = [];

  const columnCandidates = async (table: Table, category: number): Promise<Candidate[]> =>
    (await columnsOf(provider, table)).map((column) => ({
      label: column.name,
      apply: quote(column.name),
      type: 'property',
      detail: column.dataType,
      category,
    }));

  const tableCandidate = (table: Table, category: number, qualify: boolean): Candidate => ({
    label: table.name,
    apply:
      qualify && table.schema !== null && table.schema !== schema?.defaultSchema
        ? `${quoteName(table.schema, dialect)}.${quote(table.name)}`
        : quote(table.name),
    type: table.kind === 'view' || table.kind === 'materializedView' ? 'class' : 'type',
    detail: table.schema ?? undefined,
    category,
  });

  if (target.qualifier.length > 0) {
    const name = target.qualifier.at(-1) ?? '';
    const qualifierSchema = target.qualifier.length > 1 ? (target.qualifier.at(-2) ?? null) : null;
    const source: TableSource | undefined =
      sources.find((s) => s.alias !== null && same(s.alias, name)) ??
      sources.find((s) => s.alias === null && same(s.table, name));
    const table =
      schema &&
      (source ? findTable(schema, source.schema, source.table) : findTable(schema, qualifierSchema, name));
    if (table) candidates.push(...(await columnCandidates(table, 0)));
    if (schema && target.qualifier.length === 1) {
      const schemaName = schema.schemas.find((s) => same(s, name));
      if (schemaName !== undefined) {
        for (const t of schema.tables)
          if (t.schema === schemaName) candidates.push(tableCandidate(t, 1, false));
        for (const f of schema.functions) {
          if (f.schema === schemaName) {
            candidates.push({
              label: f.name,
              apply: quote(f.name),
              type: 'function',
              detail: f.signature ?? undefined,
              category: 2,
            });
          }
        }
      }
    }
  } else {
    const clause = clauseAt(text, pos - base, dialect);
    const inColumns = COLUMN_CLAUSES.has(clause);
    const inTables = clause === 'from';
    const rank = inColumns
      ? { columns: 0, functions: 1, keywords: 2, tables: 3, schemas: 4 }
      : inTables
        ? { columns: 4, functions: 3, keywords: 2, tables: 0, schemas: 1 }
        : { columns: 1, functions: 2, keywords: 0, tables: 3, schemas: 4 };
    if (schema && !inTables) {
      const seen = new Map<string, Candidate>();
      for (const source of sources) {
        const table = findTable(schema, source.schema, source.table);
        if (!table) continue;
        for (const candidate of await columnCandidates(table, rank.columns)) {
          const existing = seen.get(candidate.label);
          if (existing) existing.detail = `${existing.detail ?? ''}, ${table.name}`;
          else seen.set(candidate.label, { ...candidate, detail: table.name });
        }
      }
      candidates.push(...seen.values());
    }
    if (schema) {
      for (const table of schema.tables) candidates.push(tableCandidate(table, rank.tables, true));
      for (const name of schema.schemas) {
        candidates.push({ label: name, apply: quote(name), type: 'namespace', category: rank.schemas });
      }
      for (const f of schema.functions) {
        const qualify = f.schema !== null && f.schema !== schema.defaultSchema;
        candidates.push({
          label: f.name,
          // A built-in (no schema) goes in bare: quoted, a reserved name like LEFT would read as a stored function.
          apply:
            f.schema === null
              ? f.name
              : qualify
                ? `${quoteName(f.schema, dialect)}.${quote(f.name)}`
                : quote(f.name),
          type: 'function',
          detail: f.signature ?? undefined,
          category: rank.functions,
        });
      }
    }
    if (!target.quote) {
      const { keywords, types } = keywordsFor(dialect);
      for (const word of keywords)
        candidates.push({ label: word, apply: word, type: 'keyword', category: rank.keywords });
      for (const word of types)
        candidates.push({ label: word, apply: word, type: 'type', category: rank.keywords });
    }
  }

  const options = rankCandidates(candidates, target.typed).map((candidate): Completion => ({
    label: candidate.label,
    apply: candidate.apply,
    type: candidate.type,
    detail: candidate.detail,
  }));
  // An opened quote that closeBrackets already closed is replaced too.
  const closing = target.quote && state.sliceDoc(pos, pos + 1) === target.quote ? 1 : 0;
  return { from: base + target.from, to: pos + closing, options, filter: false };
}

/** Drops what doesn't match and orders the rest: match tier, then category, then label. */
function rankCandidates(candidates: Candidate[], typed: string): Candidate[] {
  const scored: { candidate: Candidate; tier: number; span: number }[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const key = `${candidate.type}\u0000${candidate.label}\u0000${candidate.apply}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const tier = matchTier(candidate.label, typed);
    if (tier === null) continue;
    scored.push({ candidate, tier, span: tier === 1 ? (fuzzySpan(candidate.label, typed) ?? 0) : 0 });
  }
  return scored
    .sort(
      (a, b) =>
        b.tier - a.tier ||
        a.span - b.span ||
        a.candidate.category - b.candidate.category ||
        a.candidate.label.localeCompare(b.candidate.label),
    )
    .map((entry) => entry.candidate);
}

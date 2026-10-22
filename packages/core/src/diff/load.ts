import {
  DIFF_ITEMS_MAX,
  suiteError,
  type DiffObjectKind,
  type EngineId,
  type ObjectKind,
  type ObjectRef,
  type SchemaNode,
  type TableStructure,
} from '@suite/contracts';
import type { Introspector } from '@suite/driver-api';
import { tokenize } from '@suite/sql-tools';

import type { RuntimeSession } from '../runtime/managed-session';
import type { EnumObject, Scope, ScopeModel, TextObject, TriggerObject } from './model';

// loadScope (WP 5.12 §2.2): one side of a diff, through the introspector on the connection's `meta` session, so every
// catalog statement reaches the console log with origin `app` (SQL-12). Tables come from Introspector.tables in a fixed
// number of statements when the driver has it, else from table() for each one. Views, routines, triggers, sequences
// and enums take one ddl() each. The request's signal is checked between calls.

export interface LoadOptions {
  engine: EngineId;
  kinds: ReadonlySet<DiffObjectKind>;
  /** What the engine's explorer shows (DriverCapabilities.objectKinds); null asks for everything. */
  objectKinds: readonly ObjectKind[] | null;
  signal: AbortSignal;
  /** More objects than this rejects with `diffTooLarge` before anything is compared. */
  maxObjects?: number;
  /** Only the objects of these names (diff.apply's check of what its script touches). */
  only?: ReadonlySet<string>;
}

const TABLE_PARTS: readonly DiffObjectKind[] = [
  'table',
  'column',
  'index',
  'constraint',
  'foreignKey',
  'trigger',
];
const ENUM_DDL = /^\s*CREATE\s+TYPE\b[\s\S]*?\bAS\s+ENUM\b/i;

/** The catalog kinds to list for the diff kinds asked for. */
function wanted(kinds: ReadonlySet<DiffObjectKind>, available: readonly ObjectKind[] | null): ObjectKind[] {
  const out: ObjectKind[] = [];
  if (TABLE_PARTS.some((kind) => kinds.has(kind))) out.push('table');
  if (kinds.has('view')) out.push('view', 'materializedView');
  if (kinds.has('routine')) out.push('function', 'procedure');
  if (kinds.has('sequence')) out.push('sequence');
  if (kinds.has('enum')) out.push('type');
  return available === null ? out : out.filter((kind) => available.includes(kind));
}

/** An enum's labels, read from its CREATE TYPE … AS ENUM ('a', 'b') with the tokenizer. */
function enumLabels(ddl: string): string[] {
  const tokens = tokenize(ddl, 'postgres').filter((t) => t.type !== 'whitespace' && t.type !== 'comment');
  const start = tokens.findIndex((t) => t.text.toUpperCase() === 'ENUM');
  const labels: string[] = [];
  for (const token of tokens.slice(start + 1)) {
    if (token.text === ')') break;
    if (token.type === 'string') labels.push(token.text.replace(/^[Ee]?'|'$/g, '').replaceAll("''", "'"));
  }
  return labels;
}

/** Sequences a column owns: serial and identity columns' own, named in a default or by Postgres's convention. */
function ownedSequences(tables: TableStructure[]): (name: string) => boolean {
  const defaults = tables.flatMap((t) => t.columns.flatMap((c) => (c.default === null ? [] : [c.default])));
  const conventional = new Set(
    tables.flatMap((t) => t.columns.filter((c) => c.autoIncrement).map((c) => `${t.ref.name}_${c.name}_seq`)),
  );
  return (name) =>
    conventional.has(name) ||
    defaults.some((text) =>
      tokenize(text, 'postgres').some((t) => t.type === 'string' && t.text.includes(name)),
    );
}

export async function loadScope(
  session: RuntimeSession,
  scope: Scope,
  options: LoadOptions,
): Promise<ScopeModel> {
  const { kinds, signal } = options;
  const label = [scope.database, scope.schema].filter((part) => part !== null).join('.');
  const warnings: string[] = [];
  const checkAborted = (): void => {
    if (signal.aborted) throw suiteError('CANCELLED', 'The comparison was cancelled');
  };
  const introspect = async <T>(what: string, run: (i: Introspector) => Promise<T>): Promise<T> => {
    checkAborted();
    const value = await session.introspect(what, run);
    checkAborted();
    return value;
  };
  /** An object's DDL, or null with a warning when the driver has none for its kind. */
  const ddlOf = async (ref: ObjectRef): Promise<string | null> => {
    try {
      return await introspect(`DDL of ${ref.name}`, (i) => i.ddl({ ...ref, connectionId: '' }));
    } catch (error) {
      if ((error as { code?: string }).code !== 'UNSUPPORTED') throw error;
      warnings.push(`The ${ref.kind} ${ref.name} has no DDL on this server, so it isn't compared.`);
      return null;
    }
  };
  const texts = async (nodes: SchemaNode[]): Promise<TextObject[]> => {
    const out: TextObject[] = [];
    for (const node of nodes) {
      const ddl = await ddlOf(node.ref);
      if (ddl !== null) out.push({ ref: node.ref, ddl });
    }
    return out;
  };

  const objectKinds = wanted(kinds, options.objectKinds);
  const nodes =
    objectKinds.length === 0
      ? []
      : (await introspect(`Objects of ${label}`, (i) => i.objects(scope, objectKinds))).filter(
          (n) => !n.isSystem,
        );
  if (nodes.length > (options.maxObjects ?? DIFF_ITEMS_MAX))
    throw suiteError('INVALID_INPUT', `${label} has too many objects to compare at once.`, {
      hint: 'Compare fewer object kinds, or a smaller schema.',
      data: { reason: 'diffTooLarge' },
    });
  const ofKind = (...wantedKinds: ObjectKind[]) =>
    nodes.filter((n) => wantedKinds.includes(n.ref.kind) && (options.only?.has(n.ref.name) ?? true));

  let tables: TableStructure[] = [];
  const tableNodes = ofKind('table');
  if (tableNodes.length > 0) {
    checkAborted();
    const bulk =
      session.driver.introspector.tables === undefined
        ? null
        : await session.exclusive(
            'app',
            (driver, { opts }) => driver.introspector.tables?.(scope, opts) ?? Promise.resolve(null),
          );
    checkAborted();
    if (bulk !== null) {
      const listed = new Set(tableNodes.map((n) => n.ref.name));
      tables = bulk.filter((t) => t.ref.kind === 'table' && listed.has(t.ref.name));
    } else
      for (const node of tableNodes)
        tables.push(
          await introspect(`Structure of ${node.ref.name}`, (i) =>
            i.table({ ...node.ref, connectionId: '' }),
          ),
        );
    tables.sort((a, b) => (a.ref.name < b.ref.name ? -1 : a.ref.name > b.ref.name ? 1 : 0));
  }

  const triggers: TriggerObject[] = [];
  if (kinds.has('trigger'))
    for (const table of tables)
      for (const trigger of table.triggers) {
        const ref: ObjectRef = {
          ...table.ref,
          name: trigger.name,
          kind: 'trigger',
          signature: table.ref.name,
        };
        const ddl = await ddlOf(ref);
        if (ddl !== null) triggers.push({ table: table.ref.name, ref, ddl });
      }

  const owned = ownedSequences(tables);
  const enums: EnumObject[] = [];
  let otherTypes = false;
  for (const node of ofKind('type')) {
    const ddl = await ddlOf(node.ref);
    if (ddl === null) continue;
    if (ENUM_DDL.test(ddl)) enums.push({ ref: node.ref, values: enumLabels(ddl), ddl });
    else otherTypes = true;
  }
  if (otherTypes) warnings.push('Domains and composite types are not compared.');

  return {
    engine: options.engine,
    scope,
    tables,
    triggers,
    views: await texts(ofKind('view', 'materializedView')),
    routines: await texts(ofKind('function', 'procedure')),
    sequences: await texts(ofKind('sequence').filter((n) => !owned(n.ref.name))),
    enums,
    warnings,
  };
}

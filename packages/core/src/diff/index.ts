import {
  DIFF_DDL_MAX_BYTES,
  DIFF_DDL_TOTAL_MAX_BYTES,
  DIFF_ITEMS_MAX,
  suiteError,
  toSuiteError,
  type DiffItem,
  type DiffOptions,
  type SchemaDiff,
  type SchemaScope,
} from '@suite/contracts';

import { runtimeInternals } from '../runtime/internals';
import type { CoreServices, OriginPort } from '../services';
import { recordSchemaDiff } from '../timeline/structure';
import { ensureOpen } from '../transfer/common';
import { applyDiff, type ApplyResult } from './apply';
import { compareModels } from './compare';
import { sameFamily } from './engines';
import { laravelMigration } from './laravel';
import { loadScope } from './load';
import type { Scope } from './model';
import { scriptSelection } from './script';
import { createDiffStore, type DiffStore } from './store';

// Schema diff (WP 5.12): diff.compare loads both scopes in parallel, compares them and holds the result; diff.script
// builds statements for a selection of a held diff's items; diff.apply runs them through the gate, and an applied diff
// goes to the timeline of the target's protected Project environments.

const stores = new WeakMap<object, DiffStore>();

/** The held diffs of one runtime, as the schema caches hang off theirs. */
function storeOf(services: Pick<CoreServices, 'connections'>): DiffStore {
  let store = stores.get(services.connections);
  if (!store) {
    store = createDiffStore();
    stores.set(services.connections, store);
  }
  return store;
}

/**
 * An item's DDL as the renderer shows it: past DIFF_DDL_MAX_BYTES, cut short (scripts always use the full text, held
 * here). A UTF-16 code unit takes at most 3 bytes in UTF-8, so the cut needs no encoding.
 */
export function clipDdl(ddl: string | null, maxBytes = DIFF_DDL_MAX_BYTES): string | null {
  if (ddl === null || Buffer.byteLength(ddl, 'utf8') <= maxBytes) return ddl;
  let cut = ddl.slice(0, Math.floor(maxBytes / 3) - 1);
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return `${cut}…`;
}

const tooLarge = (message: string) =>
  suiteError('INVALID_INPUT', message, {
    hint: 'Compare fewer object kinds, or one schema at a time.',
    data: { reason: 'diffTooLarge' },
  });

const ddlBytes = (items: DiffItem[]): number =>
  items.reduce(
    (total, i) => total + Buffer.byteLength(i.sourceDdl ?? '') + Buffer.byteLength(i.targetDdl ?? ''),
    0,
  );

const LIMITS = { items: DIFF_ITEMS_MAX, bytes: DIFF_DDL_TOTAL_MAX_BYTES, itemBytes: DIFF_DDL_MAX_BYTES };

/**
 * The items as the renderer gets them, each DDL clipped to `itemBytes`. The size check counts the full DDL the core
 * holds, not the clipped text: a diff of many long definitions is refused even though each one sent is short.
 */
export function checkedItems(items: DiffItem[], limits = LIMITS): DiffItem[] {
  if (items.length > limits.items)
    throw tooLarge('These schemas differ in too many objects to compare at once.');
  if (ddlBytes(items) > limits.bytes)
    throw tooLarge('These schemas differ in more DDL than one comparison holds.');
  return items.map((item) => ({
    ...item,
    sourceDdl: clipDdl(item.sourceDdl, limits.itemBytes),
    targetDdl: clipDdl(item.targetDdl, limits.itemBytes),
  }));
}

export async function compareSchemas(
  services: CoreServices,
  params: { source: SchemaScope; target: SchemaScope; options: DiffOptions },
  origin: OriginPort,
  signal: AbortSignal,
): Promise<SchemaDiff> {
  const { source, target, options } = params;
  await ensureOpen(services, source.connectionId, origin);
  await ensureOpen(services, target.connectionId, origin);
  const { connections } = runtimeInternals(services);
  const runtimes = [connections.ready(source.connectionId), connections.ready(target.connectionId)] as const;
  const [sourceEngine, targetEngine] = runtimes.map((r) => r.config.engine);
  if (sourceEngine === undefined || targetEngine === undefined || !sameFamily(sourceEngine, targetEngine))
    throw suiteError(
      'INVALID_INPUT',
      `A ${sourceEngine ?? ''} schema can't be compared with a ${targetEngine ?? ''} one.`,
      {
        data: { reason: 'engineMismatch' },
      },
    );

  const kinds = new Set(options.kinds);
  const sides = [source, target].map(async (side, i) => {
    const runtime = runtimes[i === 0 ? 0 : 1];
    const scope: Scope = { database: side.database ?? runtime.defaultDatabase(), schema: side.schema };
    const session = await connections.session(side.connectionId, 'meta', { database: scope.database });
    const model = await loadScope(session, scope, {
      engine: runtime.config.engine,
      kinds,
      objectKinds: runtime.capabilities?.objectKinds ?? null,
      signal,
    });
    return { model, session };
  });
  const [loadedSource, loadedTarget] = await Promise.all(sides);
  if (!loadedSource || !loadedTarget) throw suiteError('INTERNAL', 'A side of the comparison did not load');
  const comparison = await compareModels(
    loadedSource.model,
    loadedTarget.model,
    options,
    loadedTarget.session.dialect(),
  );

  const items = checkedItems(comparison.items);

  const warnings = [...comparison.warnings];
  if (!options.ignoreGrants) warnings.push('Grants are not compared yet.');
  if (sourceEngine !== targetEngine)
    warnings.push(
      `${sourceEngine} and ${targetEngine} are compared in their shared form: integer widths and JSON columns read the same.`,
    );

  const held = storeOf(services).hold({
    targetId: target.connectionId,
    source: loadedSource.model,
    target: loadedTarget.model,
    options,
    planned: comparison.planned,
  });
  return {
    diffId: held.diffId,
    engine: targetEngine,
    items,
    comparedAt: new Date().toISOString(),
    ...(warnings.length === 0 ? {} : { warnings }),
  };
}

export async function scriptDiff(
  services: CoreServices,
  params: { diffId: string; selection: string[]; format?: 'sql' | 'laravel' | undefined },
): Promise<{
  text: string;
  statements: string[];
  warnings: string[];
  destructiveItemIds: string[];
  transactional: boolean;
}> {
  const held = storeOf(services).get(params.diffId);
  const runtime = runtimeInternals(services).connections.ready(held.targetId);
  const script = await scriptSelection(
    held,
    params.selection,
    runtime.dialect(),
    runtime.capabilities?.transactionalDdl === true,
  );
  return {
    text:
      params.format === 'laravel'
        ? laravelMigration(script.statements, script.ownTransactionControl)
        : script.text,
    statements: script.statements,
    warnings: script.warnings,
    destructiveItemIds: script.destructiveItemIds,
    transactional: script.transactional,
  };
}

export async function applySchemaDiff(
  services: Pick<CoreServices, 'connections' | 'safety' | 'events' | 'store' | 'logger'>,
  params: { diffId: string; selection: string[]; confirmationToken?: string | undefined },
  signal?: AbortSignal,
): Promise<ApplyResult> {
  const held = storeOf(services).get(params.diffId);
  const record = (statements: number, failed: boolean) =>
    recordSchemaDiff(services, {
      connectionId: held.targetId,
      scope: held.target.scope,
      changes: params.selection.length,
      destructive: params.selection.filter((id) => held.planned.get(id)?.item.destructive === true).length,
      statements,
      failed,
    });
  try {
    const result = await applyDiff(services, held, params.selection, params.confirmationToken, signal);
    if (result.status === 'done' && result.executed > 0) await record(result.executed, false);
    return result;
  } catch (error) {
    // Statements that stayed applied before a failure (MySQL, or a SQLite script past its first rebuild) changed the
    // target: the timeline says so.
    const stayed = toSuiteError(error).data?.['executedStatements'];
    if (typeof stayed === 'number' && stayed > 0) await record(stayed, true);
    throw error;
  }
}

import type { DiffObjectKind, DiffOptions } from '@suite/contracts';
import type { Dialect } from '@suite/driver-api';
import type { SqlDialect } from '@suite/sql-tools';

import { rulesFor, type EngineRules } from './engines';
import type { Scope, ScopeModel } from './model';
import { retarget, retargetDefault } from './retarget';
import { sameDefinition, unqualified } from './tokens';

// What every step of a comparison reads (WP 5.12 §2.3): the options, the target's rules and dialect, and how names
// move from the source's scope to the target's.

export type Side = 'source' | 'target';

export interface CompareContext {
  options: DiffOptions;
  kinds: ReadonlySet<DiffObjectKind>;
  rules: EngineRules;
  /** The target's dialect: scripts and display DDL are written for the target. */
  dialect: Dialect;
  sql: SqlDialect;
  source: ScopeModel;
  target: ScopeModel;
  /** The source's and the target's qualifier (schema or database). */
  from: string | null;
  to: string | null;
  targetScope: Scope;
  sameEngine: boolean;
}

export function compareContext(
  source: ScopeModel,
  target: ScopeModel,
  options: DiffOptions,
  dialect: Dialect,
): CompareContext {
  const rules = rulesFor(target.engine);
  return {
    options,
    kinds: new Set(options.kinds),
    rules,
    dialect,
    sql: dialect.sqlToolsDialect,
    source,
    target,
    from: rules.qualifier(source.scope),
    to: rules.qualifier(target.scope),
    targetScope: target.scope,
    sameEngine: source.engine === target.engine,
  };
}

/** Source text with its qualifier moved to the target's; target text as it is. */
export const moved = (ctx: CompareContext, text: string, side: Side): string =>
  side === 'source' ? retarget(text, ctx.from, ctx.to, ctx.sql).sql : text;

/** A default moved to the target, regclass strings included (nextval('staging.x_seq')). */
export const movedDefault = (ctx: CompareContext, text: string, side: Side): string =>
  side === 'source' ? retargetDefault(text, ctx.from, ctx.to, ctx.sql) : text;

/** Text as compared: its side's own qualifier dropped. */
export const comparable = (ctx: CompareContext, text: string, side: Side): string =>
  unqualified(text, side === 'source' ? ctx.from : ctx.to, ctx.sql);

/** Two definitions, one per side, under the whitespace option. */
export const sameText = (ctx: CompareContext, source: string, target: string): boolean =>
  sameDefinition(
    comparable(ctx, source, 'source'),
    comparable(ctx, target, 'target'),
    ctx.sql,
    ctx.options.ignoreWhitespace,
  );

/**
 * The renames the user matched for one kind: source name → target name. Child kinds name their source table; a pair
 * for another table, or for a top-level kind with a table, never applies.
 */
export function renamesFor(
  ctx: CompareContext,
  kind: DiffObjectKind,
  table: string | null,
): Map<string, string> {
  return new Map(
    ctx.options.renames
      .filter((rename) => rename.kind === kind && rename.table === table)
      .map((rename) => [rename.source, rename.target]),
  );
}

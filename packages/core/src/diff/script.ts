import { suiteError, type TableChange } from '@suite/contracts';
import type { Dialect } from '@suite/driver-api';
import { splitStatements } from '@suite/sql-tools';

import { dependentViews } from './dependents';
import { rulesFor } from './engines';
import { inOrder } from './order';
import type { ScriptSource, Step } from './plan';
import { ScriptBuilder } from './script-builder';
import { scriptItem } from './script-items';
import { closesCleanly, isOneStatement, scriptText } from './statements';
import { tableTargets } from './table-targets';

// scriptSelection (WP 5.12 §2.4): the statements that apply the selected items to the target, from the held plan
// only, never from renderer input. Tables go through the target's Dialect.structure(), drops of other objects
// through structure({ kind: 'dropObject' }), and views, routines, triggers, sequences and enums are created from the
// source's own DDL, retargeted. That DDL may only hold CREATE, COMMENT and non-destructive ALTER statements, and every
// statement of the script must split to exactly one statement, so the gate, which classifies each statement whole,
// sees everything that runs.

export type { ScriptSource } from './plan';

export interface Script {
  statements: string[];
  /** The statements, each closed by `;`: splits back into exactly `statements`. */
  text: string;
  warnings: string[];
  destructiveItemIds: string[];
  /** Indexes into `statements` of those that lose data (safety reason `dataLoss`, K3). */
  dataLossStatements: ReadonlySet<number>;
  transactional: boolean;
  /** Some statements bring their own transaction control (a SQLite rebuild). */
  ownTransactionControl: boolean;
  /** How many statements each part has, in order: a part is one item's (or one table's) statements. */
  partSizes: number[];
}

const PHASE: Record<Step, number> = { drop: 0, alter: 5, add: 8 };
const PINNING = new Set<TableChange['kind']>(['alterColumn', 'dropColumn', 'renameColumn']);
/**
 * Drops of a table's indexes, keys and checks: they go before its other changes, because dropping a column also drops
 * those on it (a SQLite rebuild, Postgres), and their own drop would then find nothing.
 */
const PART_DROPS = new Set<TableChange['kind']>(['dropIndex', 'dropForeignKey', 'dropUnique', 'dropCheck']);
const partDropsFirst = (changes: TableChange[]): TableChange[] =>
  changes.toSorted((a, b) => Number(!PART_DROPS.has(a.kind)) - Number(!PART_DROPS.has(b.kind)));

export async function scriptSelection(
  held: ScriptSource,
  selection: readonly string[],
  dialect: Dialect,
  transactionalDdl: boolean,
): Promise<Script> {
  const unknown = selection.filter((id) => !held.planned.has(id));
  if (unknown.length > 0)
    throw suiteError('INVALID_INPUT', `This comparison has no item ${unknown.join(', ')}.`, {
      data: { reason: 'unknownDiffItem' },
    });
  const chosen = new Set(selection);
  const rules = rulesFor(held.target.engine);
  const b = new ScriptBuilder(dialect);
  const tables = tableTargets(held, chosen);

  for (const [id, planned] of held.planned) {
    if (!chosen.has(id)) continue;
    if (planned.failure !== null) {
      b.warnings.push(planned.failure);
      continue;
    }
    b.warnings.push(...planned.warnings);
    await scriptItem(b, held, tables, rules, planned);
  }

  // Each table's changes: one ALTER per item and step, or, where the engine rebuilds the table, one per step.
  const pinned = new Set<string>();
  for (const table of tables.all()) {
    const groups = new Map<string, { itemIds: string[]; step: Step; changes: TableChange[] }>();
    for (const entry of table.entries) {
      const key = rules.inlineForeignKeys ? entry.step : `${entry.itemId}:${entry.step}`;
      const group = groups.get(key) ?? { itemIds: [], step: entry.step, changes: [] };
      if (!group.itemIds.includes(entry.itemId)) group.itemIds.push(entry.itemId);
      group.changes.push(entry.change);
      groups.set(key, group);
      if (PINNING.has(entry.change.kind) && table.current) pinned.add(table.current.ref.name);
    }
    for (const { itemIds, step, changes } of groups.values())
      await b.structure(
        { phase: PHASE[step], rank: 2, itemIds },
        { kind: 'alterTable', ref: table.ref, changes: partDropsFirst(changes) },
        table.current,
      );
  }

  if (rules.viewsPinTables)
    for (const { view, reason, recreate } of dependentViews(held, chosen, pinned, b.sql)) {
      const fields = {
        rank: 0,
        itemIds: [],
        name: view.ref.name,
        requires: b.names(view.ddl, view.ref.name),
      };
      await b.drop({ ...fields, phase: 2 }, view.ref);
      if (recreate) {
        b.fromServer({ ...fields, phase: 6 }, view.ref, `view ${view.ref.name}`, view.ddl);
        b.warnings.push(`Recreates view ${view.ref.name}, which depends on ${reason}.`);
      } else
        b.warnings.push(`Drops view ${view.ref.name}, which depends on ${reason}, which this script drops.`);
    }

  const ordered = inOrder(b.parts, (phase, names) => {
    if (phase === 2 || phase === 6)
      b.warnings.push(
        `${names.join(', ')} depend on each other in a cycle; the script keeps their name order.`,
      );
  });

  const statements: string[] = [];
  const dataLossStatements = new Set<number>();
  const partSizes: number[] = [];
  let transactional = transactionalDdl;
  for (const part of ordered) {
    // Each statement whole, and none ending inside a string or comment that would swallow the next once joined.
    if (!part.statements.every((s) => isOneStatement(s, b.sql) && closesCleanly(s, b.sql))) {
      const names = part.itemIds.map((id) => held.planned.get(id)?.item.name ?? id).join(', ');
      b.warnings.push(`A statement for ${names} isn't one whole statement, so it isn't scripted.`);
      continue;
    }
    const lossy = part.itemIds.some((id) => held.planned.get(id)?.item.destructive === true);
    for (const s of part.statements) {
      if (lossy) dataLossStatements.add(statements.length);
      statements.push(s);
    }
    partSizes.push(part.statements.length);
    if (!part.transactional) transactional = false;
  }
  const text = scriptText(statements, b.sql);
  const split = splitStatements(text, b.sql).map((piece) => piece.text.trim());
  if (split.length !== statements.length || split.some((piece, i) => piece !== statements[i]?.trim()))
    throw suiteError('INTERNAL', "The script doesn't split back into its statements, so it isn't offered.");
  return {
    statements,
    text,
    warnings: [...new Set(b.warnings)],
    destructiveItemIds: selection.filter((id) => held.planned.get(id)?.item.destructive === true),
    dataLossStatements,
    transactional,
    ownTransactionControl: b.ownTransactionControl,
    partSizes,
  };
}

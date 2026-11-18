import type { EngineRules } from './engines';
import { enumScript } from './engines/postgres';
import type { PlannedChange, ScriptSource } from './plan';
import type { ScriptBuilder } from './script-builder';
import { addEntry, type TableTargets } from './table-targets';

// One selected item's part of the script (WP 5.12 §2.4): what it drops, creates or adds to its table's changes, in the
// phases order.ts runs. Table changes are only collected here; script.ts turns each table's into its ALTERs.

export async function scriptItem(
  b: ScriptBuilder,
  held: ScriptSource,
  tables: TableTargets,
  rules: EngineRules,
  planned: PlannedChange,
): Promise<void> {
  const { plan, item } = planned;
  const itemIds = [item.id];
  const what = `${item.kind} ${item.name}`;
  switch (plan.type) {
    case 'createTable': {
      // Where keys are written inside CREATE TABLE (SQLite), a table goes after the new tables its keys reference;
      // elsewhere they are added last (phase 8), so the name order stands.
      const T = plan.table;
      const requires = rules.inlineForeignKeys
        ? new Set(T.foreignKeys.map((fk) => fk.referencedTable))
        : new Set<string>();
      await b.structure(
        { phase: 5, rank: 0, itemIds, name: T.name, requires },
        { kind: 'createTable', table: T },
      );
      return;
    }
    case 'dropTable': {
      const T = plan.table;
      // Keys into the table go first: a cycle of keys between two dropped tables can't be dropped otherwise.
      if (!rules.inlineForeignKeys)
        for (const other of held.target.tables)
          for (const fk of other.foreignKeys)
            if (fk.referencedTable === T.ref.name && other.ref.name !== T.ref.name) {
              const target = tables.existing(other.ref.name);
              if (target)
                addEntry(target, {
                  itemId: item.id,
                  step: 'drop',
                  change: { kind: 'dropForeignKey', name: fk.name },
                });
            }
      const requires = new Set(T.foreignKeys.map((fk) => fk.referencedTable));
      await b.drop({ phase: 3, rank: 0, itemIds, name: T.ref.name, requires }, T.ref);
      return;
    }
    case 'alterTable': {
      const target = tables.existing(plan.table.ref.name);
      if (plan.renameTo !== null)
        await b.structure(
          { phase: 5, rank: 1, itemIds },
          { kind: 'renameObject', ref: plan.table.ref, newName: plan.renameTo },
          plan.table,
        );
      for (const p of plan.parts)
        if (target) addEntry(target, { itemId: item.id, step: p.step, change: p.change });
      return;
    }
    case 'tableChild': {
      const target = tables.parentOf(item.parentId);
      if (target === null)
        b.warnings.push(`The table of ${item.kind} ${item.name} isn't in this comparison.`);
      else for (const p of plan.parts) addEntry(target, { itemId: item.id, step: p.step, change: p.change });
      return;
    }
    case 'trigger':
      if (plan.target)
        await b.drop(
          { phase: 1, rank: 0, itemIds },
          { ...plan.target.ref, kind: 'trigger', signature: plan.target.table },
        );
      if (plan.source) b.fromServer({ phase: 7, rank: 0, itemIds }, plan.source.ref, what, plan.source.ddl);
      return;
    case 'text': {
      const sequence = item.kind === 'sequence';
      if (plan.target) {
        const { ref, ddl } = plan.target;
        await b.drop(
          {
            phase: sequence ? 3 : 2,
            rank: sequence ? 1 : 0,
            itemIds,
            name: ref.name,
            requires: b.names(ddl, ref.name),
          },
          ref,
        );
      }
      if (plan.source) {
        const { ref, ddl } = plan.source;
        b.fromServer(
          { phase: sequence ? 4 : 6, rank: 0, itemIds, name: ref.name, requires: b.names(ddl, ref.name) },
          ref,
          what,
          ddl,
        );
      }
      return;
    }
    case 'enum':
      if (plan.source && plan.target) {
        if (rules.family !== 'postgres') {
          b.warnings.push(`Enum ${item.name} changes are scripted on Postgres only.`);
          return;
        }
        const swap = enumScript(
          { ref: plan.target.ref, from: plan.target.values, to: plan.source.values },
          b.dialect,
          plan.uses,
        );
        b.warnings.push(...swap.warnings);
        b.push({ phase: 4, rank: 0, itemIds, statements: swap.statements });
      } else if (plan.target) await b.drop({ phase: 3, rank: 1, itemIds }, plan.target.ref);
      else if (plan.source)
        b.fromServer({ phase: 4, rank: 0, itemIds }, plan.source.ref, what, plan.source.ddl);
      return;
  }
}

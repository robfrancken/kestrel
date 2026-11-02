import type { AlterColumnPart, DriverCapabilities, StructureOperation, TableChange } from '@suite/contracts';

// What the engine lets the structure editor do (WP 5.5 plan §2.12): an engine that takes only some changes
// (ClickHouse) lists them in structureChanges, structureOperations and alterColumnParts, each absent for "every one".
// The editor hides what isn't listed and disables an existing column's fields it can't change, so the user learns
// before the core's preview refuses it.

/** An existing column's fields: its name changes through renameColumn, the rest through alterColumn. */
export type ColumnField = 'name' | AlterColumnPart | 'autoIncrement' | 'collation';

export interface StructureLimits {
  change(kind: TableChange['kind']): boolean;
  operation(kind: StructureOperation['kind']): boolean;
  /** Whether an existing column's `field` may change. A new column keeps every field. */
  field(field: ColumnField): boolean;
}

type Lists = Pick<DriverCapabilities, 'structureChanges' | 'structureOperations' | 'alterColumnParts'>;

export function structureLimits(capabilities: Partial<Lists> | null | undefined): StructureLimits {
  const { structureChanges, structureOperations, alterColumnParts } = capabilities ?? {};
  const change = (kind: TableChange['kind']): boolean => !structureChanges || structureChanges.includes(kind);
  return {
    change,
    operation: (kind) => !structureOperations || structureOperations.includes(kind),
    field(field) {
      if (field === 'name') return change('renameColumn');
      if (!change('alterColumn')) return false;
      // With the parts listed, autoIncrement and collation can't change either (review of #484).
      return !alterColumnParts || (alterColumnParts as readonly string[]).includes(field);
    },
  };
}

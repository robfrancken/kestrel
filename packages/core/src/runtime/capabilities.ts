import {
  suiteError,
  type ColumnDef,
  type ColumnDefinition,
  type DefaultValue,
  type DriverCapabilities,
  type StructureOperation,
  type TableStructure,
} from '@suite/contracts';

// The 2.46.0 capabilities the core honours (WP 5.5 plan §2.12): an engine without transactions or row edits, or one
// that takes only some structure changes (ClickHouse). Each is absent for "everything", so an engine that declares
// none of them is handled as before. Nothing here names an engine.

type Capabilities = DriverCapabilities | null | undefined;

/** The engine edits rows later, as background mutations: no result or table page is editable, no row edit runs. */
export const rowEditsOff = (capabilities: Capabilities): boolean => capabilities?.rowEdits === false;

/** The engine has no BEGIN, COMMIT or ROLLBACK. */
export const transactionsOff = (capabilities: Capabilities): boolean => capabilities?.transactions === false;

/** UNSUPPORTED for a row edit on an engine without row edits. */
export const rowEditsRefused = () =>
  suiteError(
    'UNSUPPORTED',
    'This engine runs updates and deletes later, as background mutations, so the grid can’t edit rows',
    { hint: 'Change rows with ALTER TABLE … UPDATE or DELETE in a query.' },
  );

const textOrNull = (text: string | null): string | null =>
  text === null || text.trim() === '' ? null : text.trim();

/** The default as the database reports it, as the structure editor reads it. */
function reportedDefault(text: string | null): DefaultValue {
  if (text === null) return { kind: 'none' };
  if (/^null(::[\w\s]+)?$/i.test(text.trim())) return { kind: 'null' };
  return { kind: 'expression', sql: text };
}

function sameDefault(a: DefaultValue, b: DefaultValue): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'literal' && b.kind === 'literal')
    return JSON.stringify(a.value) === JSON.stringify(b.value);
  if (a.kind === 'expression' && b.kind === 'expression') return a.sql.trim() === b.sql.trim();
  return true;
}

/** The parts of `current` an alterColumn's new definition changes, by ColumnDefinition field. */
function changedParts(current: ColumnDef, next: ColumnDefinition, name: string): string[] {
  const changed: string[] = [];
  if (next.name !== name) changed.push('name');
  if (next.dataType.trim().toLowerCase() !== current.dataType.trim().toLowerCase()) changed.push('type');
  if (next.nullable !== current.nullable) changed.push('nullable');
  if (!sameDefault(next.default, reportedDefault(current.default))) changed.push('default');
  if (next.autoIncrement !== current.autoIncrement) changed.push('autoIncrement');
  if (textOrNull(next.collation) !== textOrNull(current.collation)) changed.push('collation');
  if (textOrNull(next.comment) !== textOrNull(current.comment)) changed.push('comment');
  return changed;
}

/**
 * Why the engine can't run `op`, naming the first operation, change or column part it doesn't list; null when it can
 * (always, for an engine that lists none). `current` is the table an alterTable changes, as the catalog has it now.
 */
export function capabilityRefusal(
  capabilities: Capabilities,
  op: StructureOperation,
  current: TableStructure | null,
): string | null {
  if (!capabilities) return null;
  const { structureOperations, structureChanges, alterColumnParts } = capabilities;
  if (structureOperations && !structureOperations.includes(op.kind))
    return `This engine can’t run this structure operation: ${op.kind}.`;
  if (op.kind !== 'alterTable') return null;
  // An alterColumn after a renameColumn in the same change names the column by its new name.
  const renamedFrom = new Map(
    op.changes.flatMap((c) => (c.kind === 'renameColumn' ? [[c.newName, c.name] as const] : [])),
  );
  for (const change of op.changes) {
    if (structureChanges && !structureChanges.includes(change.kind))
      return `This engine can’t make this structure change: ${change.kind}.`;
    if (change.kind !== 'alterColumn' || !alterColumnParts) continue;
    const was = renamedFrom.get(change.name) ?? change.name;
    const column = current?.columns.find((c) => c.name === was);
    if (!column) continue;
    // With the parts listed, every other field must stay as it is: a rename is renameColumn (review of #484).
    const refused = changedParts(column, change.column, change.name).filter(
      (part) => !(alterColumnParts as readonly string[]).includes(part),
    );
    if (refused.length > 0)
      return `This engine can change only a column’s ${alterColumnParts.join(', ')} here, and this changes its ${refused.join(', ')}. Make the change with ALTER TABLE in a query.`;
  }
  return null;
}

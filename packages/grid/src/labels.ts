// Text the grid shows itself (03 §11): English defaults that the owning feature replaces with its localized
// strings through the `labels` prop.
export interface GridLabels {
  filter: string;
  columnMenu: string;
  hideColumn: string;
  columns: string;
  resize: string;
  primaryKey: string;
  foreignKey: string;
}

export const DEFAULT_LABELS: GridLabels = {
  filter: 'Filter',
  columnMenu: 'Column menu',
  hideColumn: 'Hide column',
  columns: 'Columns',
  resize: 'Resize column',
  primaryKey: 'Primary key',
  foreignKey: 'Foreign key',
};

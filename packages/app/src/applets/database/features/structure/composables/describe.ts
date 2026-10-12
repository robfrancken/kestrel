import type { DefaultValue, TableChange } from '@suite/contracts';

import type { Translate } from './context';

// One line of plain text per staged change, for the pending list (the SQL itself comes from the core's preview).

export function defaultText(value: DefaultValue): string {
  switch (value.kind) {
    case 'none':
      return '';
    case 'null':
      return 'NULL';
    case 'literal':
      return typeof value.value === 'string' ? `'${value.value}'` : JSON.stringify(value.value);
    case 'expression':
      return value.sql;
  }
}

export function describeChange(change: TableChange, t: Translate): string {
  switch (change.kind) {
    case 'addColumn': {
      const { column } = change;
      const position =
        change.after === undefined
          ? ''
          : change.after === null
            ? t('structure.change.first')
            : t('structure.change.after', { column: change.after });
      return t('structure.change.addColumn', {
        name: column.name,
        type: column.dataType,
        details: [
          defaultText(column.default) &&
            t('structure.change.default', { value: defaultText(column.default) }),
          position,
        ]
          .filter(Boolean)
          .join(', '),
      }).trim();
    }
    case 'alterColumn': {
      const { column } = change;
      const parts = [
        column.dataType,
        column.nullable ? 'NULL' : 'NOT NULL',
        defaultText(column.default) && t('structure.change.default', { value: defaultText(column.default) }),
        column.autoIncrement ? t('structure.change.autoIncrement') : '',
        column.comment ? t('structure.change.comment', { comment: column.comment }) : '',
      ].filter(Boolean);
      return t('structure.change.alterColumn', { name: change.name, details: parts.join(', ') });
    }
    case 'dropColumn':
      return t('structure.change.dropColumn', { name: change.name });
    case 'renameColumn':
      return t('structure.change.renameColumn', { name: change.name, newName: change.newName });
    case 'addIndex': {
      const columns = change.index.columns
        .map((c) => `${c.name ?? `(${c.expression ?? ''})`}${c.order ? ` ${c.order}` : ''}`)
        .join(', ');
      return t(change.index.unique ? 'structure.change.addUniqueIndex' : 'structure.change.addIndex', {
        name: change.index.name ?? t('structure.change.unnamed'),
        columns,
      });
    }
    case 'dropIndex':
      return t('structure.change.dropIndex', { name: change.name });
    case 'addForeignKey': {
      const fk = change.foreignKey;
      return t('structure.change.addForeignKey', {
        name: fk.name ?? t('structure.change.unnamed'),
        columns: fk.columns.join(', '),
        table: fk.referencedTable,
        referenced: fk.referencedColumns.join(', '),
      });
    }
    case 'dropForeignKey':
      return t('structure.change.dropForeignKey', { name: change.name });
    case 'addCheck':
      return t('structure.change.addCheck', {
        name: change.name ?? t('structure.change.unnamed'),
        expression: change.expression,
      });
    case 'dropCheck':
      return t('structure.change.dropCheck', { name: change.name });
    case 'addUnique':
      return t('structure.change.addUnique', {
        name: change.name ?? t('structure.change.unnamed'),
        columns: change.columns.join(', '),
      });
    case 'dropUnique':
      return t('structure.change.dropUnique', { name: change.name });
    case 'setPrimaryKey':
      return change.columns
        ? t('structure.change.setPrimaryKey', { columns: change.columns.join(', ') })
        : t('structure.change.dropPrimaryKey');
    case 'setComment':
      return change.comment === null
        ? t('structure.change.clearComment')
        : t('structure.change.setComment', { comment: change.comment });
  }
}

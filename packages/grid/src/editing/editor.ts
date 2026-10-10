import type { CellValue, EditValue } from '@suite/contracts';

import type { GridLabels } from '../labels';
import type { GridColumn } from '../types';
import type { Validation, ValidationError } from './validate';

// What every in-cell editor shares (WP 1.9 item 6): its props and events, the keys that finish an edit, and the
// guard that makes an editor finish exactly once (a blur after Enter or Escape is ignored).

/** Where the active cell goes after a commit: stay, or Tab and Shift+Tab. */
export type EditMove = 'none' | 'next' | 'previous';

export interface EditorProps {
  column: GridColumn;
  /** The value the cell shows: the staged value when there is one, else the source's. */
  value: CellValue | undefined;
  /** A printable key that started the edit: the editor starts from it instead of the value. */
  initialText?: string;
  labels: GridLabels;
}

export interface EditorEmits {
  commit: [value: EditValue, move: EditMove];
  cancel: [];
}

const ERROR_LABELS: Record<ValidationError, keyof GridLabels> = {
  required: 'required',
  number: 'invalidNumber',
  integer: 'invalidInteger',
  decimal: 'invalidDecimal',
  boolean: 'invalidBoolean',
  enum: 'invalidEnum',
  date: 'invalidDate',
  time: 'invalidTime',
  timestamp: 'invalidTimestamp',
  json: 'invalidJson',
};

export function errorText(error: ValidationError, labels: GridLabels): string {
  return labels[ERROR_LABELS[error]];
}

export function editorName(column: GridColumn, labels: GridLabels): string {
  return labels.editorName.replace('{column}', column.name);
}

export interface Finisher {
  /** Commits the validated value with `move`, unless it is invalid or the editor already finished. */
  commit(move: EditMove): void;
  cancel(): void;
  /** Enter, Tab, Shift+Tab and Escape; returns whether the key was the editor's. */
  onKeydown(event: KeyboardEvent): boolean;
  /** Focus left the editor: commit a valid value, discard an invalid one. */
  onBlur(): void;
}

export function useFinisher(
  emit: { (event: 'commit', value: EditValue, move: EditMove): void; (event: 'cancel'): void },
  validation: () => Validation,
): Finisher {
  let done = false;
  const finisher: Finisher = {
    commit(move) {
      if (done) return;
      const current = validation();
      if (!current.ok) return;
      done = true;
      emit('commit', current.value, move);
    },
    cancel() {
      if (done) return;
      done = true;
      emit('cancel');
    },
    onKeydown(event) {
      if (event.altKey || event.ctrlKey || event.metaKey) return false;
      switch (event.key) {
        case 'Enter':
          if (event.shiftKey) return false;
          finisher.commit('none');
          break;
        case 'Tab':
          finisher.commit(event.shiftKey ? 'previous' : 'next');
          break;
        case 'Escape':
          finisher.cancel();
          break;
        default:
          return false;
      }
      event.preventDefault();
      event.stopPropagation();
      return true;
    },
    onBlur() {
      if (!validation().ok) finisher.cancel();
      else finisher.commit('none');
    },
  };
  return finisher;
}

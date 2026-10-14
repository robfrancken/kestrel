import type { CellValue, EditValue } from '@suite/contracts';

import type { GridLabels } from '../labels';
import type { GridColumn } from '../types';
import type { Validation, ValidationError } from './validate';

// What every in-cell editor shares (WP 1.9 item 6): its props and events, the keys that finish an edit, and the
// guard that makes an editor finish exactly once (a blur after Enter or Escape is ignored).

/**
 * How an edit finished: stay, Tab and Shift+Tab, or `blur` (focus left for somewhere else, which keeps it: the
 * grid doesn't take focus back).
 */
export type EditMove = 'none' | 'next' | 'previous' | 'blur';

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

/**
 * What an `editor-<column key>` slot gets (database 1.x §3.3): the owner's editor for one column, rendered in the
 * editor box instead of the built-in editor. The grid keeps when an editor may open, its position, focus return,
 * Tab movement and closing when the source or its columns change. Only the first `commit` or `finish` counts.
 */
export interface EditorSlotProps {
  row: number;
  column: GridColumn;
  /** The staged value when there is one, else the source's. */
  value: CellValue | undefined;
  /** A printable key that started the edit. */
  initialText: string | undefined;
  labels: GridLabels;
  /** Emits `edit` once, like the built-in editors; nothing when the value is unchanged. */
  commit(value: EditValue, move: EditMove): void;
  /** Ends the edit without emitting: the owner staged the cells itself. */
  finish(move: EditMove): void;
  /** The built-in editor's rules for this column: typed text → the value, or the localized error. */
  validate(text: string): { ok: true; value: EditValue } | { ok: false; message: string };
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
  /**
   * Focus left the editor: commit a valid value, discard an invalid one. A blur because the window went to the
   * background is ignored; the editor is still there when the user comes back.
   */
  onBlur(): void;
}

export interface FinisherSource {
  validation(): Validation;
  /** Nothing typed or toggled: a commit gives back the value the editor started from, so NULL stays NULL. */
  pristine(): boolean;
  original(): CellValue | undefined;
}

/** Whether a key belongs to an IME composition (Chromium sends keyCode 229 for its keys). */
export function isComposing(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

export function useFinisher(
  emit: { (event: 'commit', value: EditValue, move: EditMove): void; (event: 'cancel'): void },
  source: FinisherSource,
): Finisher {
  let done = false;
  const valid = () => source.pristine() || source.validation().ok;
  const finisher: Finisher = {
    commit(move) {
      if (done) return;
      if (source.pristine()) {
        done = true;
        emit('commit', source.original() ?? null, move);
        return;
      }
      const current = source.validation();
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
      // Keys while an IME is composing confirm or cancel the composition, not the edit.
      if (isComposing(event)) return false;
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
      if (!document.hasFocus()) return;
      if (valid()) finisher.commit('blur');
      else finisher.cancel();
    },
  };
  return finisher;
}

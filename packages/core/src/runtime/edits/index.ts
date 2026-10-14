import type { ConfirmationRequired, ObjectRef, RowChange } from '@suite/contracts';

import type { SafetyGate } from '#core/services';
import type { RuntimeConnectionManager } from '../connection-manager';
import type { SchemaService } from '../schema/service';
import { commit, type CommitResult } from './commit';
import { preview } from './preview';
import { PreviewLog } from './previews';

// edits.* (spec 01 §4.4, 02 §5.13): staged row changes as exact SQL, and what you review is what runs.

export interface EditsDeps {
  connections: RuntimeConnectionManager;
  safety: SafetyGate;
  schema: SchemaService;
  previews: PreviewLog;
}

export interface EditsService {
  preview(
    ref: ObjectRef,
    changes: RowChange[],
  ): Promise<{ statements: string[]; confirmation: ConfirmationRequired | null }>;
  commit(ref: ObjectRef, changes: RowChange[], confirmationToken?: string): Promise<CommitResult>;
}

export function createEditsService(deps: Omit<EditsDeps, 'previews'>): EditsService {
  const full: EditsDeps = { ...deps, previews: new PreviewLog() };
  return {
    preview: (ref, changes) => preview(full, ref, changes),
    commit: (ref, changes, token) => commit(full, ref, changes, token),
  };
}

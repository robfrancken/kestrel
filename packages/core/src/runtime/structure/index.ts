import type { ConfirmationRequired, StructureOperation } from '@suite/contracts';

import type { EventBus, SafetyGate } from '../../services';
import type { RuntimeConnectionManager } from '../connection-manager';
import { PreviewLog } from '../edits/previews';
import type { SchemaService } from '../schema/service';
import { apply, type ApplyResult } from './apply';
import { preview } from './preview';

// structure.* (spec 01 §4.4, 02 §5.14): DDL from the dialect, reviewed, then applied exactly as reviewed.

export interface StructureDeps {
  connections: RuntimeConnectionManager;
  safety: SafetyGate;
  schema: SchemaService;
  events: EventBus;
  previews: PreviewLog;
}

export interface StructureService {
  preview(
    connectionId: string,
    database: string | null,
    op: StructureOperation,
  ): Promise<{
    statements: string[];
    warnings: string[];
    transactional: boolean;
    confirmation: ConfirmationRequired | null;
  }>;
  apply(
    connectionId: string,
    database: string | null,
    op: StructureOperation,
    confirmationToken?: string,
  ): Promise<ApplyResult>;
}

export function createStructureService(deps: Omit<StructureDeps, 'previews'>): StructureService {
  const full: StructureDeps = { ...deps, previews: new PreviewLog() };
  return {
    preview: (connectionId, database, op) => preview(full, connectionId, database, op),
    apply: (connectionId, database, op, token) => apply(full, connectionId, database, op, token),
  };
}

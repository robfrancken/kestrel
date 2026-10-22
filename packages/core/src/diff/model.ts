import type { EngineId, ObjectRef, TableStructure } from '@suite/contracts';

// One side of a schema diff (WP 5.12 §2.1): the core's own in-memory model, loaded through the introspector. The
// renderer never sees it, only the DiffItems and script text built from it.

export interface Scope {
  database: string | null;
  schema: string | null;
}

/** A view, routine or standalone sequence, compared and scripted through its DDL. */
export interface TextObject {
  ref: ObjectRef;
  ddl: string;
}

/** A trigger and the table it belongs to (the source's name for it in the source model). */
export interface TriggerObject {
  table: string;
  ref: ObjectRef;
  ddl: string;
}

/** A Postgres enum, its labels in order. */
export interface EnumObject {
  ref: ObjectRef;
  values: string[];
  ddl: string;
}

export interface ScopeModel {
  engine: EngineId;
  scope: Scope;
  /** Tables only; views are text objects. */
  tables: TableStructure[];
  triggers: TriggerObject[];
  /** Views and materialized views. */
  views: TextObject[];
  /** One per signature. */
  routines: TextObject[];
  /** Standalone sequences: those a column owns belong to the column. */
  sequences: TextObject[];
  enums: EnumObject[];
  /** What the load left out, for SchemaDiff.warnings. */
  warnings: string[];
}

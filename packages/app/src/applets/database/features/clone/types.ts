import type { EnvironmentTag } from '@suite/contracts';

/** What database.cloneTables carries (the catalogue's payload). */
export interface CloneTablesPayload {
  fromEnv: string;
  toEnv: string;
  tables: string[];
  masking: 'project';
}

/** One end of a clone: an environment's one linked connection and its database. */
export interface CloneSide {
  connectionId: string;
  database: string;
  /** The environment for people ("Staging"), and its tag. */
  environment: string;
  tag: EnvironmentTag;
}

/** What the dialog plans: the hand-off resolved to connections. */
export interface CloneRequest {
  from: CloneSide;
  into: CloneSide;
  tables: string[];
  masking: 'project';
}

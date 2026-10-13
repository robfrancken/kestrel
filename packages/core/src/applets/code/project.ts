import { suiteError } from '@suite/contracts';

import type { AppStore, ProjectRecord } from '../../store/types';

/** The stored Project; NOT_FOUND for an unknown id. */
export function projectRecord(store: AppStore, projectId: string): ProjectRecord {
  const found = store.projects.get(projectId);
  if (!found) throw suiteError('NOT_FOUND', `Project ${projectId} not found`);
  return found;
}

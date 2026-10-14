import { stricterRung, type EnvironmentTag, type RiskClass } from '@suite/contracts';

import type { AppStore } from '../store/types';

// Retires protection.confirmTags (suite principles §4.2): the setting stays in the schema so old settings files load,
// but nothing reads it after this one-shot migration.

const MARKER = 'core.migrations.confirmTagsToLadder';
const RAISED: readonly RiskClass[] = ['execute', 'deploy', 'provision'];

/**
 * Spec §4.2: each tag in protection.confirmTags gets at least `confirm` for execute, deploy and provision. Runs once
 * (marker: store.uiState 'core.migrations.confirmTagsToLadder'); never lowers a rung; leaves confirmTags as it is.
 */
export function migrateConfirmTags(store: AppStore): { changed: EnvironmentTag[] } {
  if (store.uiState.get(MARKER) !== null) return { changed: [] };
  const settings = store.settings.get();
  const ladder = structuredClone(settings['safety.ladder']);
  const changed: EnvironmentTag[] = [];
  for (const tag of new Set(settings['protection.confirmTags'])) {
    const policy = ladder[tag];
    let raised = false;
    for (const riskClass of RAISED) {
      const next = stricterRung(policy[riskClass], 'confirm');
      if (next === policy[riskClass]) continue;
      policy[riskClass] = next;
      raised = true;
    }
    if (raised) changed.push(tag);
  }
  if (changed.length > 0) store.settings.set('safety.ladder', ladder);
  store.uiState.set(MARKER, { at: new Date().toISOString(), changed });
  return { changed };
}

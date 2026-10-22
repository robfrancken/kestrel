import type { SiteProcess, SitesProjectSection } from '@suite/contracts';

import type { SiteProcessSetting } from '#core/store/types';
import { DEV_READY_MS, type ProcessTemplate, type SiteFacts } from '../detect';

// Local sites design §4.3 and §10.1 (WP 13.8): a site's processes in three layers, key by key: detected, then the
// project file's recipe (a key set to null removes a detected process), then the user's own (a personal process).
// Argv stays as written: {php}, {pm} and {port} are filled when it runs.

export interface LayeredTemplate extends ProcessTemplate {
  origin: SiteProcess['origin'];
}

/** A command of the recipe's or the user's for `key`; a replaced detected process keeps its environment and wait. */
function own(
  key: string,
  run: readonly string[],
  port: boolean,
  enabled: boolean,
  origin: 'project' | 'personal',
  detected: ProcessTemplate | undefined,
): LayeredTemplate {
  return {
    key,
    argv: [...run],
    enabled,
    takesPort: port,
    readiness: port ? 'port' : 'spawned',
    readyWithinMs: port ? detected?.readyWithinMs || DEV_READY_MS : 0,
    env: detected?.env ?? {},
    origin,
  };
}

export function layeredTemplates(
  detected: readonly ProcessTemplate[],
  section: SitesProjectSection | null,
  personal: Readonly<Record<string, SiteProcessSetting>>,
): LayeredTemplate[] {
  const byKey = new Map(detected.map((template) => [template.key, template]));
  const layered = new Map<string, LayeredTemplate>(
    detected.map((template) => [template.key, { ...template, origin: 'detected' }]),
  );
  for (const [key, entry] of Object.entries(section?.processes ?? {}))
    if (entry === null) layered.delete(key);
    else
      layered.set(
        key,
        own(key, entry.run, entry.port === true, entry.start !== 'manual', 'project', byKey.get(key)),
      );
  for (const [key, setting] of Object.entries(personal))
    if (setting.run)
      layered.set(key, own(key, setting.run, setting.port === true, true, 'personal', byKey.get(key)));
  return [...layered.values()];
}

/** Detection's facts with the recipe's PHP and Node constraints and its docroot (checked to be inside) over them. */
export function recipeFacts(
  facts: SiteFacts,
  section: SitesProjectSection | null,
  docroot: string | null,
): SiteFacts {
  if (section === null && docroot === null) return facts;
  return {
    ...facts,
    phpConstraint: section?.php ?? facts.phpConstraint,
    nodeConstraint: section?.node ?? facts.nodeConstraint,
    docroot: docroot ?? facts.docroot,
  };
}

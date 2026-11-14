import type { SitesProjectSection } from '@suite/contracts';

import { importFile, isMapping, phpConstraint, readYaml, skippedEntry, type Imported } from './source';

// Plan §3.1.3 (WP 13.8): Herd's committed herd.yml. Its PHP version becomes the recipe's constraint; its services
// (Herd Pro's own servers) map onto the compose file's services of the same name, and only those: {brand} runs services
// through Compose, never Herd.

export const HERD_FILE = 'herd.yml';

export const importHerd = (root: string, composeServices: readonly string[]): Promise<Imported | null> =>
  importFile('herd', root, HERD_FILE, readYaml, (herd) => {
    const section: SitesProjectSection = {};
    const skipped: string[] = [];
    const php = phpConstraint(herd['php']);
    if (php !== null) section.php = php;
    const start: string[] = [];
    for (const name of isMapping(herd['services']) ? Object.keys(herd['services']) : [])
      if (composeServices.includes(name)) start.push(name);
      else skipped.push(skippedEntry(`services.${name}`, 'herdService'));
    if (start.length > 0) section.services = { start };
    return { section, skipped };
  });

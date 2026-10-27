import type { SitesProjectSection, SitesRecipeProcess } from '@suite/contracts';

import { importFile, phpConstraint, readYaml, skippedEntry, versionText, type Imported } from './source';

// Plan §3.1.3 (WP 13.8): Lerd's committed .lerd.yaml (lerd.sh/configuration): `php_version`, `node_version`, and
// `workers`, the Laravel workers it starts. Each worker it knows becomes the process that runs the same artisan command
// natively; the scheduler waits to be started by hand. Other workers (Stripe's CLI, custom ones) are skipped.

export const LERD_FILE = '.lerd.yaml';

const artisan = (...args: string[]): string[] => ['{php}', 'artisan', ...args];

const WORKERS: Record<string, SitesRecipeProcess> = {
  queue: { run: artisan('queue:work') },
  schedule: { run: artisan('schedule:work'), start: 'manual' },
  horizon: { run: artisan('horizon') },
  reverb: { run: artisan('reverb:start') },
};

export const importLerd = (root: string): Promise<Imported | null> =>
  importFile('lerd', root, LERD_FILE, readYaml, (lerd) => {
    const section: SitesProjectSection = {};
    const skipped: string[] = [];
    const php = phpConstraint(lerd['php_version']);
    if (php !== null) section.php = php;
    const node = versionText(lerd['node_version']);
    if (node !== null) section.node = node;
    const processes: Record<string, SitesRecipeProcess> = {};
    for (const worker of Array.isArray(lerd['workers']) ? (lerd['workers'] as unknown[]) : []) {
      const known =
        typeof worker === 'string' && Object.hasOwn(WORKERS, worker) ? WORKERS[worker] : undefined;
      if (typeof worker === 'string' && known) processes[worker] = structuredClone(known);
      else skipped.push(skippedEntry(`workers.${String(worker)}`, 'unknown'));
    }
    if (Object.keys(processes).length > 0) section.processes = processes;
    return { section, skipped };
  });

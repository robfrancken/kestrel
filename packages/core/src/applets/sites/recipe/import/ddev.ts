import { importFile, phpConstraint, readYaml, skippedEntry, type Imported } from './source';

// Plan §3.1.3 (WP 13.8): DDEV's committed .ddev/config.yaml. Its `php_version` becomes the recipe's constraint; its
// database is DDEV's own container, so it is skipped rather than mapped onto the site's services.

export const DDEV_FILE = '.ddev/config.yaml';

export const importDdev = (root: string): Promise<Imported | null> =>
  importFile('ddev', root, DDEV_FILE, readYaml, (ddev) => {
    const php = phpConstraint(ddev['php_version']);
    return {
      section: php === null ? {} : { php },
      skipped: ddev['database'] === undefined ? [] : [skippedEntry('database', 'ddevDatabase')],
    };
  });

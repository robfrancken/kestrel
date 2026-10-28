import { brand } from '@suite/brand';
import type {
  DeployLogSourceId,
  DeployLogSourceKind,
  DeployLogUnavailableReason,
  DeployStrategy,
} from '@suite/contracts';

import { siteNames } from '#core/applets/deploy/changes/areas/site';
import { deployPath, slug } from '#core/applets/deploy/changes/templates';
import type { UsableTarget } from '../targets';

// An environment's logs (deploy Phase 4 plan §3.2, DEPLOY-39), from its project file and never from a path a window
// sends: the app's own, read as the SSH login (a link there leads only to what that login can already read; a root
// login reads none, `unsafeLogPath`, since the app's user could point it at any file), and
// nginx's, PHP-FPM's and the workers', root's, where the site and workers areas write them (templates/nginx-site.conf,
// areas/workers.ts).

const exe = brand.executableName;
const PHP_VERSION = /^\d{1,2}\.\d{1,2}$/;

export interface LogSource {
  id: DeployLogSourceId;
  kind: DeployLogSourceKind;
  /** The file; for the app, laravel.log until the check names the newest of it and the daily files. */
  path: string;
  /** Read as root (`sudo -n`), or as the login. */
  root: boolean;
  /** Why it can't be read whatever the Server holds: the environment has no site, or no PHP version. */
  reason: Extract<DeployLogUnavailableReason, 'noSite' | 'noPhp'> | null;
}

/** Where Laravel writes its log: in the live release, or in the script strategy's checkout. */
export const appLogFolder = (path: string, strategy: DeployStrategy): string =>
  `${path}${strategy === 'script' ? '' : '/current'}/storage/logs`;

/** The environment's sources, in the order a window lists them; PHP-FPM's is the site's PHP version's. */
export function logSources(target: Pick<UsableTarget, 'settings' | 'recipe'>): LogSource[] {
  const path = deployPath(target.settings.path);
  const { site, workers = [] } = target.settings;
  const php = site?.php ?? target.recipe.php ?? '';
  const nginx = `/var/log/nginx/${siteNames(path).name}`;
  const noSite = site === undefined ? 'noSite' : null;
  return [
    {
      id: 'app',
      kind: 'app',
      path: `${appLogFolder(path, target.recipe.strategy)}/laravel.log`,
      root: false,
      reason: null,
    },
    { id: 'nginxAccess', kind: 'nginxAccess', path: `${nginx}.access.log`, root: true, reason: noSite },
    { id: 'nginxError', kind: 'nginxError', path: `${nginx}.error.log`, root: true, reason: noSite },
    {
      id: 'phpFpm',
      kind: 'phpFpm',
      path: `/var/log/php${php}-fpm.log`,
      root: true,
      reason: PHP_VERSION.test(php) ? null : 'noPhp',
    },
    ...workers.map((worker): LogSource => ({
      id: `worker:${worker.name}`,
      kind: 'worker',
      path: `/var/log/${exe}/${slug(path)}/${worker.name}.log`,
      root: true,
      reason: null,
    })),
  ];
}

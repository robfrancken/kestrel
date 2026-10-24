import { suiteError, type SiteParity } from '@suite/contracts';

import type { MockState } from '#mock-core/runtime/state';
import { phpRuntimes, pickPhp } from './detect';
import { folderOf, mainSiteOf, siteRecord } from './store';

// Parity in the mock (local sites design §4.6 workflow 12, Phase 3 plan §3.5): the Project's main site against the
// environment's linked Server. Key names and whether each is set, never a value; PHP and the extensions that differ.

/** shop's .env keys: name → set or empty. The mock holds no value anywhere. */
const LOCAL_KEYS: Readonly<Record<string, 'set' | 'empty'>> = {
  APP_NAME: 'set',
  APP_ENV: 'set',
  APP_KEY: 'set',
  APP_DEBUG: 'set',
  APP_URL: 'set',
  DB_CONNECTION: 'set',
  DB_HOST: 'set',
  DB_PORT: 'set',
  DB_DATABASE: 'set',
  DB_USERNAME: 'set',
  DB_PASSWORD: 'empty',
  MAIL_MAILER: 'set',
  STRIPE_KEY: 'set',
  STRIPE_SECRET: 'set',
};

/** The server's: two of shop's keys are missing there, and one is only there. */
const SERVER_KEYS: Readonly<Record<string, 'set' | 'empty'>> = {
  ...Object.fromEntries(Object.entries(LOCAL_KEYS).filter(([key]) => !key.startsWith('STRIPE_'))),
  DB_PASSWORD: 'set',
  SENTRY_LARAVEL_DSN: 'set',
};

export function parity(
  mock: MockState,
  params: { projectId: string; environmentKey: string; siteId?: string | undefined },
): SiteParity {
  if (!mock.projectRecords.has(params.projectId))
    throw suiteError('NOT_FOUND', `Project ${params.projectId} not found`);
  const record =
    params.siteId === undefined ? mainSiteOf(mock, params.projectId) : siteRecord(mock, params.siteId);
  const link = mock.projectLinks.find(
    (candidate) =>
      candidate.projectId === params.projectId &&
      candidate.environmentKey === params.environmentKey &&
      candidate.applet === 'shared' &&
      candidate.kind === 'server',
  );
  const server = link ? (mock.savedServers.get(link.targetId) ?? null) : null;
  const problems: SiteParity['problems'] = [];
  if (record === null) problems.push('noLocalSite');
  if (server === null) problems.push('noServer');
  const folder = record === null ? null : folderOf(mock, record);
  const local = record === null ? {} : LOCAL_KEYS;
  const remote = server === null ? null : SERVER_KEYS;
  const keys = [...new Set([...Object.keys(local), ...Object.keys(remote ?? {})])].sort();
  const php =
    record === null ? null : pickPhp(phpRuntimes(mock), record.phpSetting, folder?.phpConstraint ?? null);
  const localPhp = php?.runtime?.version ?? null;
  const serverPhp = server === null ? null : '8.3.14';
  return {
    site: record === null ? null : { id: record.id, name: record.name },
    server: server === null ? null : { id: server.id, name: server.name },
    env: keys.map((key) => ({
      key,
      local: (local as Record<string, 'set' | 'empty'>)[key] ?? 'missing',
      server: remote === null ? 'unknown' : (remote[key] ?? 'missing'),
    })),
    localEnv: record === null ? 'missing' : 'present',
    serverEnv: server === null ? 'unknown' : 'present',
    truncated: false,
    php: {
      local: localPhp,
      server: serverPhp,
      match:
        localPhp === null || serverPhp === null
          ? 'unknown'
          : localPhp.split('.').slice(0, 2).join('.') === serverPhp.split('.').slice(0, 2).join('.')
            ? 'patch'
            : 'minor',
    },
    extensions:
      server === null
        ? []
        : [
            { name: 'intl', local: true, server: false },
            { name: 'redis', local: false, server: true },
          ],
    problems,
  };
}

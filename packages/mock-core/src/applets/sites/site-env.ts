import type { EnvFixture, EnvSiteLend } from '#mock-core/runtime/env-connection';
import { SITE_IDS } from './fixtures';
import { sitesOf } from './store';

// B7 (2.71.0) in the mock: what the sites applet lends connections.fromEnv, which finds this file by its name. Each
// seeded site's `.env` is a fixture, its password only whether one is there: shop's MySQL; feature-x's MariaDB, its
// password a `${VAR}` reference; blog's SQLite file; api's sqlsrv, which isn't supported.

const FIXTURES: Readonly<Record<string, EnvFixture>> = {
  [SITE_IDS.shop]: {
    from: 'laravel',
    draft: { engine: 'mysql', host: '127.0.0.1', port: 3306, database: 'shop', user: 'shop', file: null },
    password: 'set',
  },
  [SITE_IDS.featureX]: {
    from: 'laravel',
    draft: {
      engine: 'mariadb',
      host: '127.0.0.1',
      port: 3306,
      database: 'shop_feature_x',
      user: 'shop',
      file: null,
    },
    password: 'reference',
  },
  [SITE_IDS.blog]: {
    from: 'databaseUrl',
    draft: {
      engine: 'sqlite',
      host: null,
      port: null,
      database: null,
      user: null,
      file: '/Users/dev/Code/blog/database/database.sqlite',
    },
    password: 'none',
  },
  [SITE_IDS.api]: 'envUnsupported',
};

const lend: EnvSiteLend = (mock, siteId) => {
  const site = sitesOf(mock).records.get(siteId);
  if (!site) return null;
  return {
    name: site.name,
    projectId: site.projectId,
    environmentKey: site.environmentKey,
    env: FIXTURES[siteId] ?? 'envMissing',
  };
};

export default lend;

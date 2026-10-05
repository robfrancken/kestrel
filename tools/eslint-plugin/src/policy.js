/** Workspace packages each package may import (spec 01-architecture.md §3.1). */
export const ALLOWED_DEPENDENCIES = /** @type {Readonly<Record<string, readonly string[]>>} */ ({
  brand: [],
  contracts: [],
  rpc: ['contracts'],
  'sql-tools': ['contracts'],
  'driver-api': ['contracts'],
  'driver-postgres': ['driver-api', 'contracts', 'sql-tools'],
  'driver-mysql': ['driver-api', 'contracts', 'sql-tools'],
  'driver-sqlite': ['driver-api', 'contracts', 'sql-tools'],
  ssh: ['contracts'],
  core: [
    'contracts',
    'rpc',
    'driver-api',
    'driver-postgres',
    'driver-mysql',
    'driver-sqlite',
    'ssh',
    'sql-tools',
  ],
  'mock-core': ['contracts', 'rpc', 'sql-tools'],
  'ui-kit': [],
  grid: ['ui-kit', 'contracts'],
  'sql-editor': ['ui-kit', 'contracts', 'sql-tools'],
  app: ['ui-kit', 'grid', 'sql-editor', 'contracts', 'rpc', 'sql-tools', 'mock-core'],
  desktop: ['core', 'app', 'contracts', 'rpc'],
});

/** Packages that run in a browser or the renderer: no Node built-ins, no Electron (spec 01 §3). */
export const BROWSER_SAFE = new Set([
  'brand',
  'contracts',
  'rpc',
  'sql-tools',
  'mock-core',
  'ui-kit',
  'grid',
  'sql-editor',
  'app',
]);

/** Packages every workspace package may import (suite foundation design §3.1): the product's name lives there. */
export const IMPORTABLE_ANYWHERE = new Set(['brand']);

/** Workspace tooling that only test files may import. */
export const TEST_ONLY = new Set(['test-env', 'mock-core']);

/** Third-party packages @suite/contracts may import (spec 01 §3.1). */
export const CONTRACTS_EXTERNALS = new Set(['zod']);

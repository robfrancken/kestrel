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
  'driver-duckdb': ['driver-api', 'contracts', 'sql-tools'],
  // The egress gate (suite principles §3.2): only the processes that open connections import it.
  egress: ['contracts'],
  ssh: ['contracts', 'egress'],
  core: [
    'contracts',
    'rpc',
    'driver-api',
    'driver-postgres',
    'driver-mysql',
    'driver-sqlite',
    'driver-duckdb',
    'egress',
    'ssh',
    'sql-tools',
    'ui-kit',
  ],
  'mock-core': ['contracts', 'rpc', 'sql-tools', 'ui-kit'],
  'ui-kit': ['contracts'],
  grid: ['ui-kit', 'contracts'],
  'sql-editor': ['ui-kit', 'contracts', 'sql-tools'],
  app: ['ui-kit', 'grid', 'sql-editor', 'contracts', 'rpc', 'sql-tools', 'mock-core'],
  desktop: ['core', 'app', 'contracts', 'rpc', 'egress'],
});

/**
 * The only @suite/ui-kit subpath the core and the mock core may import (theming design §10): the Vue-free,
 * DOM-free themes entry, which the core loads in Node.
 */
export const UI_KIT_NODE_ENTRY = '/themes';

/** Packages that may import @suite/ui-kit only through UI_KIT_NODE_ENTRY. */
export const UI_KIT_THEMES_ONLY = new Set(['core', 'mock-core']);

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
export const TEST_ONLY = new Set(['test-env', 'mock-core', 'fake-github']);

/** Third-party packages @suite/contracts may import (spec 01 §3.1). */
export const CONTRACTS_EXTERNALS = new Set(['zod']);

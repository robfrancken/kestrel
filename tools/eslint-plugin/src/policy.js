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
  // WP 5.7: libSQL writes SQLite's SQL, so it builds on the SQLite driver's family entry (and only that).
  'driver-libsql': ['driver-api', 'contracts', 'sql-tools', 'driver-sqlite'],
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
    'driver-libsql',
    'egress',
    'ssh',
    'sql-tools',
    'ui-kit',
  ],
  // WP 5.18: suite-mcp, the stdio MCP server agents' clients start. It reaches the core only over the bridge's local
  // socket (rpc), which it opens through egress.
  'mcp-server': ['contracts', 'rpc', 'egress'],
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

/**
 * The only @suite/driver-sqlite subpath another driver may import (WP 5.7): the engine-agnostic SQLite modules
 * (dialect, introspection, plans, value rules), never the driver itself.
 */
export const DRIVER_SQLITE_FAMILY_ENTRY = '/family';

/** Packages that may import @suite/driver-sqlite only through DRIVER_SQLITE_FAMILY_ENTRY. */
export const DRIVER_SQLITE_FAMILY_ONLY = new Set(['driver-libsql']);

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
export const TEST_ONLY = new Set(['test-env', 'mock-core', 'fake-github', 'fake-gitlab']);

/** Third-party packages @suite/contracts may import (spec 01 §3.1). */
export const CONTRACTS_EXTERNALS = new Set(['zod']);

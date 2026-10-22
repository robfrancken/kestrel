import { quoteIdentifier, stringLiteral } from './dialect/quote';
import type { Target } from './target';

// Every DuckDB instance is locked down before any session connects (WP 5.4 plan §2.5, DUCK-5): no extension is
// installed or autoloaded, no secret persists, external access is off but for a data file's own path (and the
// instance's temp folder, which DuckDB adds for spilling), and the configuration is locked, so no user SQL turns any of
// it back on. The safety gate refuses ATTACH and COPY, which the engine allows in those folders and for ':memory:'
// (review of #253). Errors come as JSON, for their type and position.

/** Settings DuckDB takes when the instance is created. Lists and ICU's TimeZone can't be set here. */
export const INSTANCE_CONFIG: Readonly<Record<string, string>> = {
  autoinstall_known_extensions: 'false',
  autoload_known_extensions: 'false',
  allow_community_extensions: 'false',
  allow_unsigned_extensions: 'false',
  allow_persistent_secrets: 'false',
  errors_as_json: 'true',
};

/**
 * The settings a session may still change once the configuration is locked. Only TimeZone: it is per session and
 * reaches no file. Threads, memory and ordering are instance-wide, so one session would change another's.
 */
export const ALLOWED_CONFIGS = ['TimeZone'] as const;

/** A file's name without its folder and its last extension: the name of a data file's view. */
export const viewName = (path: string): string => {
  const base = path.split(/[\\/]/).pop() ?? path;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
};

/** What a setup connection runs, in order, before the instance serves any session. */
export function setupStatements(target: Target): string[] {
  const data = target.kind === 'data' ? target : null;
  return [
    "SET GLOBAL TimeZone = 'UTC'",
    ...(data ? [`SET GLOBAL allowed_paths = [${stringLiteral(data.path)}]`] : []),
    `SET GLOBAL allowed_configs = [${ALLOWED_CONFIGS.map(stringLiteral).join(', ')}]`,
    'SET GLOBAL enable_external_access = false',
    'SET GLOBAL lock_configuration = true',
    ...(data
      ? [
          `CREATE VIEW ${quoteIdentifier(viewName(data.path))} AS SELECT * FROM ${data.reader}(${stringLiteral(data.path)})`,
        ]
      : []),
  ];
}

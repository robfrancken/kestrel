/** Variables a child process must never inherit from the core's own environment. */
export const INHERITED_SECRETS: readonly string[] = ['PGPASSWORD', 'PGPASSFILE', 'MYSQL_PWD'];

/**
 * A child process's environment: `base` (the core's own) without the inherited secrets, plus `extra` (which wins).
 * Windows names are case-insensitive, so there the secrets are removed whatever their case, and a variable in `extra`
 * replaces a `base` one that differs only in case (`PATH` replaces the inherited `Path`).
 */
export function childEnvironment(
  extra: Record<string, string>,
  base: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const fold = (name: string) => (platform === 'win32' ? name.toUpperCase() : name);
  const dropped = new Set([...INHERITED_SECRETS, ...Object.keys(extra).map(fold)]);
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(base)) if (!dropped.has(fold(name))) env[name] = value;
  return Object.assign(env, extra);
}

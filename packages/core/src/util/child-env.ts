/** Variables a child process must never inherit from the core's own environment. */
export const INHERITED_SECRETS = ['PGPASSWORD', 'PGPASSFILE', 'MYSQL_PWD'];

/**
 * A child process's environment: `base` (the core's own) without the inherited secrets, plus `extra` (which wins).
 * Windows names are case-insensitive, so the secrets are removed whatever their case there.
 */
export function childEnvironment(
  extra: Record<string, string>,
  base: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const secrets = new Set(INHERITED_SECRETS);
  const isSecret = (name: string) =>
    platform === 'win32' ? secrets.has(name.toUpperCase()) : secrets.has(name);
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(base)) if (!isSecret(name)) env[name] = value;
  return Object.assign(env, extra);
}

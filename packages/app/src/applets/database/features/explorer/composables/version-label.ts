/**
 * The header's server version: the engine's display name first, unless the server's own version string already
 * names it (MySQL reports a bare "9.3.0"; Postgres and MariaDB name themselves).
 */
export function versionLabel(serverVersion: string, displayName: string | null): string {
  if (!displayName || serverVersion.toLowerCase().includes(displayName.toLowerCase())) return serverVersion;
  return `${displayName} ${serverVersion}`;
}

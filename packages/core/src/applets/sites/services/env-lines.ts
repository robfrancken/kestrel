import { LOCAL_S3_REGION, type NativeServiceKind, type ServiceEnvLine } from '@suite/contracts';

// The `.env` lines that point a Laravel app at a service on this computer (local sites design §8; Phase 3 plan §3.3):
// its host and port, the database for a site, and never a password, since {brand}'s services have none (Q10). Shown
// with Copy and never written: the user's `.env` is theirs. Phase 2's generated Compose services and Phase 3's native
// instances both use them. B8: S3 always signs its requests, so its lines carry the access key id of the pair the core
// made for this computer, and its secret key as a hidden line (2.78.0): only sites.services.copyEnv fills it, on main's
// clipboard. AWS_BUCKET is left for the user to fill with a bucket they made.

export type EnvLine = ServiceEnvLine;

const LOOPBACK_IP = '127.0.0.1';

/** Laravel's DB_CONNECTION for each database kind. */
const DRIVERS = { mysql: 'mysql', mariadb: 'mariadb', postgres: 'pgsql' } as const;

/**
 * The lines for `kind` on `port`; DB_DATABASE only when a site's database is known (null: an instance's own view);
 * an S3 service's access key id, once the core has made one.
 */
export function envLines(
  kind: NativeServiceKind,
  port: number,
  database: string | null,
  accessKeyId: string | null = null,
): EnvLine[] {
  switch (kind) {
    case 'mysql':
    case 'mariadb':
    case 'postgres':
      return [
        { key: 'DB_CONNECTION', value: DRIVERS[kind] },
        { key: 'DB_HOST', value: LOOPBACK_IP },
        { key: 'DB_PORT', value: String(port) },
        ...(database === null ? [] : [{ key: 'DB_DATABASE', value: database }]),
        { key: 'DB_USERNAME', value: kind === 'postgres' ? 'postgres' : 'root' },
        { key: 'DB_PASSWORD', value: '' },
      ];
    case 'redis':
      return [
        { key: 'REDIS_HOST', value: LOOPBACK_IP },
        { key: 'REDIS_PORT', value: String(port) },
      ];
    case 'mailpit':
      return [
        { key: 'MAIL_MAILER', value: 'smtp' },
        { key: 'MAIL_HOST', value: LOOPBACK_IP },
        { key: 'MAIL_PORT', value: String(port) },
      ];
    case 's3':
      return [
        { key: 'AWS_ACCESS_KEY_ID', value: accessKeyId ?? '' },
        { key: 'AWS_SECRET_ACCESS_KEY', value: '', hidden: true },
        { key: 'AWS_DEFAULT_REGION', value: LOCAL_S3_REGION },
        { key: 'AWS_BUCKET', value: '' },
        { key: 'AWS_ENDPOINT', value: `http://${LOOPBACK_IP}:${port}` },
        { key: 'AWS_USE_PATH_STYLE_ENDPOINT', value: 'true' },
      ];
  }
}

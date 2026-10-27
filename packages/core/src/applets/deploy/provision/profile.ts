import {
  PROVISION_PHP_MAX,
  ProvisionProfileSchema,
  type ProvisionProfile,
  type Server,
  type ServerProbe,
} from '@suite/contracts';

import { parseManaged } from '../changes/header';
import type { LiveFile } from '../changes/read';

// The profile a Server records, and the one a form starts from (deploy Phase 3 plan §3.1, §5.1). The recorded one is
// /etc/<exe>/provision.conf, the managed header then JSON: the Server's own text, so it is parsed with the contract's
// schema and dropped (`profileUnreadable`) when it isn't a profile this version reads. The suggestion is §5.1's
// defaults with what the Server and its linked recipes already use; it is always a valid profile.

/** What the Server records: its profile, or null; `unreadable` when a file is there but isn't one this version reads. */
export function recordedProfile(file: LiveFile | undefined): {
  profile: ProvisionProfile | null;
  unreadable: boolean;
} {
  if (file === undefined || file.kind === 'absent') return { profile: null, unreadable: false };
  const body = file.kind === 'file' ? parseManaged(file.text)?.body : undefined;
  let json: unknown;
  try {
    json = body === undefined ? undefined : JSON.parse(body);
  } catch {
    json = undefined;
  }
  const parsed = ProvisionProfileSchema.safeParse(json);
  return parsed.success ? { profile: parsed.data, unreadable: false } : { profile: null, unreadable: true };
}

const PHP_VERSION = /^\d{1,2}\.\d{1,2}$/;
const byVersion = (a: string, b: string): number => {
  const [aMajor = 0, aMinor = 0] = a.split('.').map(Number);
  const [bMajor = 0, bMinor = 0] = b.split('.').map(Number);
  return aMajor - bMajor || aMinor - bMinor;
};

/**
 * §5.1's defaults: the PHP versions the Server has and its linked recipes name (else 8.4), the newest four, with the
 * Server's CLI default when it is one of them; root login by key only when the provisioning login is root (Q2); and
 * the login's offered keys.
 */
export function suggestedProfile(input: {
  server: Pick<Server, 'user'>;
  probe: Pick<ServerProbe, 'php'>;
  linkedPhp: readonly string[];
  keys: string[];
}): ProvisionProfile {
  const named = [...input.probe.php.map((p) => p.version), ...input.linkedPhp].filter((v) =>
    PHP_VERSION.test(v),
  );
  const php = named.length === 0 ? ['8.4'] : [...new Set(named)].sort(byVersion).slice(-PROVISION_PHP_MAX);
  const current = input.probe.php.find((p) => p.cliDefault)?.version;
  return ProvisionProfileSchema.parse({
    version: 1,
    php,
    cliDefault: current !== undefined && php.includes(current) ? current : php.at(-1)!,
    database: 'none',
    redis: false,
    node: { source: 'nodesource', major: 24 },
    deployUser: 'deploy',
    authorizedKeys: input.keys,
    rootLogin: input.server.user === 'root' ? 'keys' : 'no',
    swapMiB: 2048,
    timezone: 'UTC',
    unattendedUpgrades: true,
    fail2ban: false,
  });
}

import { z } from 'zod';

import { AuthConfigSchema, TunnelConfigSchema, type AuthConfig, type TunnelConfig } from './cloud';
import { DriverCapabilitiesSchema, EngineIdSchema, type DriverCapabilities, type EngineId } from './drivers';
import { SuiteErrorSchema, type SuiteError } from './errors';

// Spec 02 §2.1: connections (EngineId lives in drivers.ts).

export type EnvironmentTag = 'local' | 'development' | 'testing' | 'staging' | 'production';
export type SafeModeLevel = 'off' | 'confirmDestructive' | 'confirmWrites' | 'confirmAll' | 'readOnly';
// number = hop index. 'cloudSecret' (WP 4.1 for 5.19): the one cloud credential a user types in, an Azure client
// secret or an AWS secret access key; profiles and SSO stay in the cloud's own tools.
export type SecretKey = 'dbPassword' | `sshPassword:${number}` | `sshPassphrase:${number}` | 'cloudSecret';
export type SecretPolicy = 'store' | 'ask';

export interface SslConfig {
  mode: 'disable' | 'prefer' | 'require' | 'verify-ca' | 'verify-full';
  caFile: string | null;
  certFile: string | null;
  keyFile: string | null;
}

export type SshAuthMethod = 'auto' | 'agent' | 'key' | 'password' | 'keyboardInteractive';
// 'auto' behaves like OpenSSH: agent → identity files (ssh config / keyFile / default keys) → keyboard-interactive → password prompt

export interface SshHop {
  alias: string | null; // Host alias from ~/.ssh/config; non-null fields below override it
  host: string | null;
  port: number | null; // default 22 or from ssh config
  user: string | null;
  auth: SshAuthMethod;
  keyFile: string | null;
}

export interface SshConfig {
  hops: SshHop[];
} // 1–5 hops; the last hop forwards to the database host

// Database 1.x §7.2 (WP 10.5): startup SQL and the pre-connect command. Only the connection form sets them: they are
// never exported, imported, synced or set from a URL, and the core enforces that.

export const PRE_CONNECT_LIMITS = {
  command: 1_024,
  args: 64,
  arg: 4_096,
  env: 32,
  envValue: 4_096,
  cwd: 4_096,
  timeoutMin: 1,
  timeoutMax: 300,
  timeoutDefault: 30,
} as const;

export const STARTUP_SQL_MAX_LENGTH = 10_000;

/** A name a pre-connect command's extra environment variable may have. */
export const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/**
 * Names that look secret. The core logger redacts fields so named; a pre-connect command's variables may not use them,
 * because they aren't stored encrypted (the tool should sign in itself).
 */
export const SECRET_NAME_PATTERN =
  /pass(word|phrase)?|secret|token|private.?key|ciphertext|plaintext|credential/i;

export interface PreConnectCommand {
  command: string; // an absolute path or a bare program name looked up on PATH; one line
  args: string[]; // one argv entry each, passed as typed (no shell); {host} {port} {user} {database} are replaced
  env: Record<string, string>; // extra variables: ENV_NAME_PATTERN names, never SECRET_NAME_PATTERN ones
  cwd: string | null; // absolute (the core checks it, as it knows the OS); null = the home folder
  output: 'password' | 'credentials' | 'none'; // first line | JSON { password, user? | username? } | only succeed
  timeoutSeconds: number; // 1–300, default 30
}

export interface ConnectionConfig {
  id: string;
  name: string;
  engine: EngineId;
  groupId: string | null;
  order: number;
  color: string | null; // '#RRGGBB'; overrides the environment color for accents
  environment: EnvironmentTag;
  safeMode: SafeModeLevel | 'default'; // 'default' = settings['safety.defaultLevels'][environment]
  host: string | null;
  port: number | null;
  socketPath: string | null;
  database: string | null;
  user: string | null;
  file: string | null; // SQLite database path
  ssl: SslConfig;
  ssh: SshConfig | null;
  options: Record<string, string>; // engine-specific options declared by DriverInfo.fields ('options.*')
  secretPolicy: Partial<Record<SecretKey, SecretPolicy>>; // missing = 'store' (or 'ask' when secret storage is weak)
  storedSecrets: SecretKey[]; // read-only: which secrets are stored; never their values
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string | null;
  // Database 1.x §7.2: absent = none, so existing rows and producers stay valid.
  startupSql?: string | null; // run on every new session; session settings and reads only (the core checks)
  preConnect?: PreConnectCommand | null; // run before connecting; its output never leaves the core
  // WP 4.1 for WP 5.19 (cloud.ts): absent or null = SSH or a direct connection, and the password. Never set from a URL
  // or an imported file; the core refuses both until 5.19.
  tunnel?: TunnelConfig | null;
  auth?: AuthConfig | null;
  // 2.55.0: a saved Server (servers.ts) to tunnel through instead of `ssh`: its jump hosts, then the Server itself
  // (`serverHops`), signing in with the Server's own secrets, which never become the connection's. Absent or null =
  // none. Never with `ssh` (`sshRouteConflict`) or a cloud tunnel (`cloudConflict`); never set from a URL. A Server
  // that is gone fails the open or test with NOT_FOUND: the connection never falls back to connecting directly.
  sshServerId?: string | null;
}

export type ConnectionDraft = Omit<
  ConnectionConfig,
  'id' | 'order' | 'storedSecrets' | 'createdAt' | 'updatedAt' | 'lastUsedAt'
> & {
  id?: string; // absent = create
  order?: number;
  secrets?: Partial<Record<SecretKey, string | null>>; // write-only; null deletes a stored secret
};

export interface ConnectionGroup {
  id: string;
  name: string;
  parentId: string | null;
  order: number;
  collapsed: boolean;
}

export type ConnectionState =
  | 'closed'
  | 'opening'
  | 'preConnecting'
  | 'sshConnecting'
  | 'tunnelConnecting' // WP 5.19: a cloud tunnel starting
  | 'signingIn' // WP 5.19: a cloud sign-in token being minted
  | 'connecting'
  | 'ready'
  | 'reconnecting'
  | 'error';

export interface ConnectionInfo {
  connectionId: string;
  engine: EngineId;
  serverVersion: string; // as reported, e.g. 'PostgreSQL 17.2'
  serverVersionNumber: number | null; // e.g. 170002
  currentDatabase: string | null;
  currentSchema: string | null;
  capabilities: DriverCapabilities; // adjusted for this server version
  safety: { level: SafeModeLevel; source: 'connection' | 'environmentDefault' };
  secretStorageWeak: boolean;
}

export interface TestStep {
  step: 'preConnect' | 'sshHop' | 'tunnel' | 'token' | 'tcp' | 'tls' | 'auth' | 'startup' | 'ready'; // tunnel, token: 5.19
  hop?: number;
  status: 'ok' | 'error' | 'skipped';
  durationMs: number;
  message?: string;
  error?: SuiteError;
}
export interface TestResult {
  ok: boolean;
  steps: TestStep[];
  serverVersion: string | null;
}

export interface KnownHost {
  id: string;
  host: string;
  port: number;
  keyType: string;
  fingerprintSha256: string; // 'SHA256:…' as OpenSSH prints it
  addedAt: string;
  source: 'suite' | 'openssh'; // 'openssh' entries are read-only
}

export interface SshConfigHost {
  alias: string;
  hostName: string | null;
  user: string | null;
  port: number | null;
  proxyJump: string | null;
  identityFiles: string[];
}

export type ExternalSource = 'tableplus' | 'dbeaver' | 'beekeeper' | 'sequelAce';

/**
 * ROB-130: what detection found of a source. `found`: read, with its count. `notFound`: not on this computer.
 * `unavailable`: there, but it couldn't be read or didn't answer in time, and `reason` says why. `chooseFile`: in a
 * location the system asks about before another app reads it (macOS's protected folders), so detection didn't look;
 * the user picks the file in the import dialog, and `path` is where the app usually keeps it, as a hint.
 */
export type ExternalSourceStatus = 'found' | 'notFound' | 'unavailable' | 'chooseFile';

export interface DetectedExternalSource {
  source: ExternalSource;
  status: ExternalSourceStatus;
  /** True only for `found` and `unavailable`: what readers before 2.11.0 go by. */
  found: boolean;
  path: string | null;
  count: number | null;
  /** For `unavailable`: a short reason for the user, never the file's contents. */
  reason?: string;
}

export interface ImportCandidate {
  key: string; // stable within one read
  name: string;
  engine: EngineId;
  draft: ConnectionDraft;
  warnings: string[];
  secretsIncluded: boolean;
  supported: boolean; // false = engine not supported in v1; shown but not importable
}

export const EnvironmentTagSchema = z.enum(['local', 'development', 'testing', 'staging', 'production']);
export const SafeModeLevelSchema = z.enum([
  'off',
  'confirmDestructive',
  'confirmWrites',
  'confirmAll',
  'readOnly',
]);
export const SecretKeySchema = z.union([
  z.literal('dbPassword'),
  z.templateLiteral(['sshPassword:', z.number().int().nonnegative()]),
  z.templateLiteral(['sshPassphrase:', z.number().int().nonnegative()]),
  z.literal('cloudSecret'),
]);
export const SecretPolicySchema = z.enum(['store', 'ask']);

export const SslConfigSchema = z.object({
  mode: z.enum(['disable', 'prefer', 'require', 'verify-ca', 'verify-full']),
  caFile: z.string().nullable(),
  certFile: z.string().nullable(),
  keyFile: z.string().nullable(),
});

export const SshAuthMethodSchema = z.enum(['auto', 'agent', 'key', 'password', 'keyboardInteractive']);

export const SshHopSchema = z.object({
  alias: z.string().nullable(),
  host: z.string().nullable(),
  port: z.number().int().min(1).max(65535).nullable(),
  user: z.string().nullable(),
  auth: SshAuthMethodSchema,
  keyFile: z.string().nullable(),
});

export const SshConfigSchema = z.object({ hops: z.array(SshHopSchema).min(1).max(5) });

/**
 * 2.55.0: a connection tunnels through its own SSH hops or through a saved Server (`sshServerId`), never both. The core
 * and the mock reject both in `connections.save`, `.test` and `.open` as INVALID_INPUT with
 * `data: { field: 'sshServerId' }`. Returns the message, or null.
 */
export function sshRouteConflict(draft: {
  ssh: unknown;
  sshServerId?: string | null | undefined;
}): string | null {
  return draft.ssh !== null && draft.ssh !== undefined && draft.sshServerId
    ? "A connection can't use its own SSH hops and a saved SSH server together."
    : null;
}

const NO_NUL = /^[^\0]*$/;
const ONE_LINE = /^[^\0\r\n]*$/;

export const PreConnectCommandSchema = z.object({
  command: z.string().min(1).max(PRE_CONNECT_LIMITS.command).regex(ONE_LINE, 'One line, no NUL characters'),
  args: z
    .array(z.string().max(PRE_CONNECT_LIMITS.arg).regex(NO_NUL, 'No NUL characters'))
    .max(PRE_CONNECT_LIMITS.args),
  env: z
    .record(
      z
        .string()
        .regex(ENV_NAME_PATTERN)
        .refine((name) => !SECRET_NAME_PATTERN.test(name), 'Secret-looking names are not stored'),
      z.string().max(PRE_CONNECT_LIMITS.envValue).regex(NO_NUL, 'No NUL characters'),
    )
    .refine(
      (env) => Object.keys(env).length <= PRE_CONNECT_LIMITS.env,
      `At most ${PRE_CONNECT_LIMITS.env} variables`,
    ),
  cwd: z.string().max(PRE_CONNECT_LIMITS.cwd).regex(NO_NUL, 'No NUL characters').nullable(),
  output: z.enum(['password', 'credentials', 'none']),
  timeoutSeconds: z
    .number()
    .int()
    .min(PRE_CONNECT_LIMITS.timeoutMin)
    .max(PRE_CONNECT_LIMITS.timeoutMax)
    .default(PRE_CONNECT_LIMITS.timeoutDefault),
});

const connectionFields = {
  name: z.string().min(1),
  engine: EngineIdSchema,
  groupId: z.string().nullable(),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .nullable(),
  environment: EnvironmentTagSchema,
  safeMode: z.union([SafeModeLevelSchema, z.literal('default')]),
  host: z.string().nullable(),
  port: z.number().int().min(1).max(65535).nullable(),
  socketPath: z.string().nullable(),
  database: z.string().nullable(),
  user: z.string().nullable(),
  file: z.string().nullable(),
  ssl: SslConfigSchema,
  ssh: SshConfigSchema.nullable(),
  options: z.record(z.string(), z.string()),
  secretPolicy: z.partialRecord(SecretKeySchema, SecretPolicySchema),
  startupSql: z.string().max(STARTUP_SQL_MAX_LENGTH).nullable().optional(),
  preConnect: PreConnectCommandSchema.nullable().optional(),
  tunnel: TunnelConfigSchema.nullable().optional(),
  auth: AuthConfigSchema.nullable().optional(),
  sshServerId: z.string().min(1).nullable().optional(),
};

export const ConnectionConfigSchema = z.object({
  id: z.string(),
  ...connectionFields,
  order: z.number(),
  storedSecrets: z.array(SecretKeySchema),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastUsedAt: z.string().nullable(),
});

export const ConnectionDraftSchema = z.object({
  ...connectionFields,
  id: z.string().optional(),
  order: z.number().optional(),
  secrets: z.partialRecord(SecretKeySchema, z.string().nullable()).optional(),
});

export const ConnectionGroupSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  parentId: z.string().nullable(),
  order: z.number(),
  collapsed: z.boolean(),
});

export const ConnectionStateSchema = z.enum([
  'closed',
  'opening',
  'preConnecting',
  'sshConnecting',
  'tunnelConnecting',
  'signingIn',
  'connecting',
  'ready',
  'reconnecting',
  'error',
]);

export const SafetyLevelInfoSchema = z.object({
  level: SafeModeLevelSchema,
  source: z.enum(['connection', 'environmentDefault']),
});

export const ConnectionInfoSchema = z.object({
  connectionId: z.string(),
  engine: EngineIdSchema,
  serverVersion: z.string(),
  serverVersionNumber: z.number().nullable(),
  currentDatabase: z.string().nullable(),
  currentSchema: z.string().nullable(),
  capabilities: DriverCapabilitiesSchema,
  safety: SafetyLevelInfoSchema,
  secretStorageWeak: z.boolean(),
});

export const TestStepSchema = z.object({
  step: z.enum(['preConnect', 'sshHop', 'tunnel', 'token', 'tcp', 'tls', 'auth', 'startup', 'ready']),
  hop: z.number().int().optional(),
  status: z.enum(['ok', 'error', 'skipped']),
  durationMs: z.number(),
  message: z.string().optional(),
  error: SuiteErrorSchema.optional(),
});

export const TestResultSchema = z.object({
  ok: z.boolean(),
  steps: z.array(TestStepSchema),
  serverVersion: z.string().nullable(),
});

export const KnownHostSchema = z.object({
  id: z.string(),
  host: z.string(),
  port: z.number().int(),
  keyType: z.string(),
  fingerprintSha256: z.string(),
  addedAt: z.string(),
  source: z.enum(['suite', 'openssh']),
});

export const SshConfigHostSchema = z.object({
  alias: z.string(),
  hostName: z.string().nullable(),
  user: z.string().nullable(),
  port: z.number().int().nullable(),
  proxyJump: z.string().nullable(),
  identityFiles: z.array(z.string()),
});

export const ExternalSourceSchema = z.enum(['tableplus', 'dbeaver', 'beekeeper', 'sequelAce']);

export const ExternalSourceStatusSchema = z.enum(['found', 'notFound', 'unavailable', 'chooseFile']);

export const DetectedExternalSourceSchema = z
  .object({
    source: ExternalSourceSchema,
    status: ExternalSourceStatusSchema,
    found: z.boolean(),
    path: z.string().nullable(),
    count: z.number().nullable(),
    reason: z.string().optional(),
  })
  .refine(
    (detected) => detected.found === (detected.status === 'found' || detected.status === 'unavailable'),
    '`found` is true only for found and unavailable sources',
  );

export const ImportCandidateSchema = z.object({
  key: z.string(),
  name: z.string(),
  engine: EngineIdSchema,
  draft: ConnectionDraftSchema,
  warnings: z.array(z.string()),
  secretsIncluded: z.boolean(),
  supported: z.boolean(),
});

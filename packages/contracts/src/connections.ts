import { z } from 'zod';

import { DriverCapabilitiesSchema, EngineIdSchema, type DriverCapabilities, type EngineId } from './drivers';
import { FtErrorSchema, type FtError } from './errors';

// Spec 02 §2.1: connections (EngineId lives in drivers.ts).

export type EnvironmentTag = 'local' | 'development' | 'testing' | 'staging' | 'production';
export type SafeModeLevel = 'off' | 'confirmDestructive' | 'confirmWrites' | 'confirmAll' | 'readOnly';
export type SecretKey = 'dbPassword' | `sshPassword:${number}` | `sshPassphrase:${number}`; // number = hop index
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
  'closed' | 'opening' | 'sshConnecting' | 'connecting' | 'ready' | 'reconnecting' | 'error';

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
  step: 'sshHop' | 'tcp' | 'tls' | 'auth' | 'ready';
  hop?: number;
  status: 'ok' | 'error' | 'skipped';
  durationMs: number;
  message?: string;
  error?: FtError;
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
  source: 'freetable' | 'openssh'; // 'openssh' entries are read-only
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
export interface ImportCandidate {
  key: string; // stable within one read
  name: string;
  engine: EngineId;
  draft: ConnectionDraft;
  warnings: string[];
  secretsIncluded: boolean;
  supported: boolean; // false = engine not supported by FreeTable v1; shown but not importable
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
  'sshConnecting',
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
  step: z.enum(['sshHop', 'tcp', 'tls', 'auth', 'ready']),
  hop: z.number().int().optional(),
  status: z.enum(['ok', 'error', 'skipped']),
  durationMs: z.number(),
  message: z.string().optional(),
  error: FtErrorSchema.optional(),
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
  source: z.enum(['freetable', 'openssh']),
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

export const ImportCandidateSchema = z.object({
  key: z.string(),
  name: z.string(),
  engine: EngineIdSchema,
  draft: ConnectionDraftSchema,
  warnings: z.array(z.string()),
  secretsIncluded: z.boolean(),
  supported: z.boolean(),
});

import {
  ConnectionFieldSpecSchema,
  DriverCapabilitiesSchema,
  ExternalIdSchema,
  ObjectKindSchema,
  isSecretKeyName,
  type DriverFeature,
  type DriverInfo,
} from '@suite/contracts';
import { z } from 'zod';

import { DialectProfileSchema } from './profile';
import { PROTOCOL_VERSION_PATTERN } from './version';

// The manifest, `suite-driver.json` (WP 5.1 §3.1.2): what a driver serves, read from the user's data folder before the
// driver ever runs. Listing a driver reads only this, so every engine's DriverInfo and dialect profile are here, and
// every field is bounded and checked: the file is untrusted input.

/** The manifest's name in a driver's folder: the code name, which a brand rename never changes. */
export const MANIFEST_FILE_NAME = 'suite-driver.json';

/** `${process.platform}-${process.arch}` values a manifest may ship a binary for. */
export const DRIVER_PLATFORMS = [
  'darwin-arm64',
  'darwin-x64',
  'linux-x64',
  'linux-arm64',
  'win32-x64',
  'win32-arm64',
] as const;
export type DriverPlatform = (typeof DRIVER_PLATFORMS)[number];

/**
 * The optional abilities protocol 1.0 carries. Not `killProcess` or `securityDdl`: the core runs their SQL tied only
 * to a dialect it ships (WP 5.1 §1.2 item 3).
 */
export const EXTERNAL_DRIVER_FEATURES = [
  'explainPlan',
  'explainAnalyze',
  'processList',
  'locks',
  'serverStatus',
  'serverVariables',
  'principals',
  'privileges',
] as const satisfies readonly DriverFeature[];

const unique = <T>(items: readonly T[]): boolean => new Set(items).size === items.length;

/**
 * An external engine's capabilities: no backup programs to run, no security DDL, only protocol 1.0's features. A
 * session's own capabilities follow the same rules.
 */
export const ExternalCapabilitiesSchema = DriverCapabilitiesSchema.extend({
  backup: z.null(),
  identifierMaxLength: z.number().int().positive().max(1024),
  objectKinds: z.array(ObjectKindSchema).max(16).refine(unique, 'An object kind is listed twice'),
  features: z.array(z.enum(EXTERNAL_DRIVER_FEATURES)).max(8).refine(unique).optional(),
  security: z.never().optional(),
});

const OPTION_KEY = /^options\.[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/;

/** Secret option names isSecretKeyName doesn't know, compared without case, `_`, `.` or `-`. */
const SECRET_OPTION_NAMES = new Set(['pwd', 'sslkey', 'connectionstring']);

/** Whether an option's name says it holds a secret: options are stored in the plain config and never redacted. */
const isSecretOption = (name: string): boolean =>
  isSecretKeyName(name) || SECRET_OPTION_NAMES.has(name.toLowerCase().replace(/[_.-]/g, ''));

const FieldSchema = ConnectionFieldSpecSchema.extend({
  key: z.union([
    z.enum(['host', 'port', 'socketPath', 'database', 'user', 'password', 'file']),
    z
      .templateLiteral(['options.', z.string()])
      .refine((key) => OPTION_KEY.test(key), 'An option key is options.<name>')
      // Stored in the plain config and never redacted: a secret belongs in the password field, kept as a secret.
      .refine((key) => !isSecretOption(key.slice('options.'.length)), 'An option may not hold a secret'),
  ]),
  label: z.string().max(120),
  placeholder: z.string().max(200).optional(),
  defaultValue: z.union([z.string().max(200), z.number(), z.boolean()]).optional(),
  choices: z
    .array(z.object({ value: z.string().max(200), label: z.string().max(120) }))
    .max(100)
    .optional(),
  help: z.string().max(500).optional(),
}).refine((field) => field.kind !== 'password' || field.key === 'password', {
  // The connection form binds every password field to the connection's one database password secret.
  message: 'Only the password field may be a password',
});

export const ExternalEngineInfoSchema = z.object({
  engine: ExternalIdSchema,
  displayName: z.string().min(1).max(64),
  defaultPort: z.number().int().min(1).max(65535).nullable(),
  fields: z
    .array(FieldSchema)
    .max(32)
    .refine((fields) => unique(fields.map((f) => f.key)), 'A field key is listed twice'),
  capabilities: ExternalCapabilitiesSchema,
  urlSchemes: z
    .array(z.string().regex(/^[a-z][a-z0-9+.-]{0,31}$/))
    .max(4)
    .refine(unique),
  fileExtensions: z
    .array(z.string().regex(/^[a-z0-9]{1,16}$/))
    .max(8)
    .refine(unique),
});

/** `DriverInfo` as a manifest declares it: the core adds `icon`, `external` and `unavailable`. */
export type ExternalEngineInfo = Omit<DriverInfo, 'icon' | 'external' | 'unavailable'>;

/**
 * A path inside the driver's folder: relative, `/` separators, no `.` or `..` segment, no drive letter. Discovery
 * also resolves it and refuses one that leaves the folder or is a link.
 */
const BinaryPathSchema = z
  .string()
  .min(1)
  .max(256)
  .refine(
    (path) =>
      !/[\\:]|\p{Cc}/u.test(path) &&
      !path.startsWith('/') &&
      path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..'),
    'A binary path is relative to the driver folder, with / separators',
  );

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

const isHttpsUrl = (text: string): boolean => {
  try {
    return new URL(text).protocol === 'https:';
  } catch {
    return false;
  }
};

const ManifestEngineSchema = z
  .object({ info: ExternalEngineInfoSchema, profile: DialectProfileSchema })
  .refine((engine) => !engine.info.capabilities.explain || engine.profile.explainPrefix !== null, {
    message: 'An engine that can explain needs an explain prefix',
    path: ['profile', 'explainPrefix'],
  });

export const DriverManifestSchema = z.object({
  manifest: z.literal(1),
  id: ExternalIdSchema,
  name: z.string().min(1).max(64),
  version: z.string().max(64).regex(SEMVER),
  /** The newest protocol version the driver speaks; discovery lists a driver of another major unavailable. */
  protocol: z.string().regex(PROTOCOL_VERSION_PATTERN),
  license: z
    .string()
    .max(64)
    .regex(/^[A-Za-z0-9.+:() -]+$/),
  repository: z.string().max(256).refine(isHttpsUrl, 'The repository is an https URL'),
  description: z.string().max(500).optional(),
  binaries: z
    .partialRecord(
      z.enum(DRIVER_PLATFORMS),
      z.object({ path: BinaryPathSchema, sha256: z.string().regex(/^[0-9a-f]{64}$/) }),
    )
    .refine((binaries) => Object.keys(binaries).length > 0, 'A manifest ships at least one binary'),
  /** Passed to the binary as they are, never through a shell. */
  args: z
    .array(
      z
        .string()
        .max(256)
        .refine((arg) => !arg.includes('\0')),
    )
    .max(16)
    .optional(),
  engines: z
    .array(ManifestEngineSchema)
    .min(1)
    .max(8)
    .refine((engines) => unique(engines.map((e) => e.info.engine)), 'An engine is listed twice'),
});

export type DriverManifest = z.infer<typeof DriverManifestSchema>;
export type ManifestEngine = DriverManifest['engines'][number];

import { z } from 'zod';

import { isSecretKeyName } from '#contracts/projects';
import { utf8Text } from '#contracts/text';
import { ComposeServiceSchema } from './recipe';

// Local sites design §8 (WP 13.6, 2.28.0): a site's services through the user's own Docker Compose or Podman, never
// installed by {brand}. A missing runtime is a normal state with a message, not an error. Published ports are moved to
// 127.0.0.1 by an override file {brand} writes; a generated compose file binds 127.0.0.1 and holds no credentials.

// B8 (2.76.0): `s3`, S3-compatible storage from RustFS, as a generated Compose service (the native one's fallback).
export const SERVICE_KINDS = ['mysql', 'postgres', 'redis', 'mailpit', 's3'] as const;
export type ServiceKind = (typeof SERVICE_KINDS)[number];

// Phase 3 (2.32.0): native services, one instance per kind and line for the whole user (native.ts). Their kinds, states
// and ids live here because a site's Services tab lists the instances it uses. B8 (2.76.0): `s3`, from RustFS.
export const NATIVE_SERVICE_KINDS = ['mysql', 'mariadb', 'postgres', 'redis', 'mailpit', 's3'] as const;
export type NativeServiceKind = (typeof NATIVE_SERVICE_KINDS)[number];

export const NATIVE_SERVICE_STATES = [
  'notInstalled',
  'stopped',
  'starting',
  'running',
  'stopping',
  'crashed',
] as const;
export type NativeServiceState = (typeof NATIVE_SERVICE_STATES)[number];

/** `<kind>-<line>`: mysql-8.4, postgres-18, s3-1. */
export const NATIVE_SERVICE_ID_PATTERN =
  /^(?:mysql|mariadb|postgres|redis|mailpit|s3)-\d{1,2}(?:\.\d{1,2})?$/;

/**
 * B8: the S3 service's region. Its key pair is no longer a public constant (2.78.0, replacing 2.76.0's
 * LOCAL_S3_CREDENTIALS): a page that rebinds its DNS to 127.0.0.1 could sign requests with a pair everyone knows. The
 * core makes a random pair per computer the first time an S3 instance is set up, keeps it, and uses it for the native
 * instance and the generated Compose service alike. The access key id shows in the `.env` lines; the secret key is a
 * `hidden` line (ServiceEnvLine), which only sites.services.copyEnv puts anywhere: on main's clipboard.
 */
export const LOCAL_S3_REGION = 'us-east-1';

/** A native instance a site uses (its .env points at it), as the site's Services tab lists it. */
export interface SiteServiceNative {
  id: string;
  kind: NativeServiceKind;
  state: NativeServiceState;
  port: number | null;
}

export const CONTAINER_TOOLS = ['docker', 'podman'] as const;
export type ContainerTool = (typeof CONTAINER_TOOLS)[number];

export interface ContainerRuntimeState {
  tool: ContainerTool | null;
  // ready; notInstalled: no docker or podman found; daemonDown: found, but its engine doesn't answer; noCompose: the
  // tool has no compose command.
  state: 'ready' | 'notInstalled' | 'daemonDown' | 'noCompose';
  version: string | null; // Compose's version, when known
}

export interface SiteServicePort {
  hostIp: string; // as it will be published: '127.0.0.1' once the override applies
  published: number;
  target: number;
  loopback: boolean;
}

export interface SiteService {
  name: string;
  image: string | null;
  state: 'running' | 'starting' | 'stopped' | 'exited' | 'unknown';
  health: 'healthy' | 'unhealthy' | 'starting' | null;
  ports: SiteServicePort[];
  wanted: boolean; // in the recipe's services.start (all of them when there is no list)
  startedHere: boolean; // {brand} started it this session, so quitting stops it
}

export interface SiteServices {
  runtime: ContainerRuntimeState;
  source: {
    kind: 'recipe' | 'project' | 'generated' | 'none'; // the recipe's compose file, one in the root, {brand}'s, none
    file: string | null; // relative to the site folder; the generated file's name for 'generated'
    sail: boolean; // a Laravel Sail project: its app service is never started (the app runs natively)
  };
  services: SiteService[];
  // enforced: published ports are moved to 127.0.0.1; notNeeded: none publishes beyond loopback; unsupported: this
  // Compose can't take the override (older than 2.24.4), so start needs allowLan.
  loopbackOnly: 'enforced' | 'notNeeded' | 'unsupported';
  native: SiteServiceNative[]; // Phase 3 (2.32.0): the native instances the site uses
  exposedUis: SiteServiceExposedUi[]; // 2.80.0: generated services' web UIs left outside the router's Host check
}

/**
 * #886's follow-up (2.80.0): a generated service's web UI, Mailpit's or RustFS's console, still published straight from
 * Docker. Neither has a sign-in or checks Host, so a page that rebinds its DNS to 127.0.0.1 could read what it holds and
 * delete it. Starting the services moves the UI behind the router, which refuses any Host but 127.0.0.1 and localhost
 * on its port. It never rewrites a generated file the user edited: the Services tab then says the UI is exposed, and
 * how to fix it.
 */
export interface SiteServiceExposedUi {
  service: string; // the Compose service: mailpit, s3
  port: number; // where Docker publishes the UI on 127.0.0.1
}

export const MAX_SITE_SERVICES = 64;
export const SERVICE_LOG_LINES = 2000;
export const SERVICE_LOG_BYTES = 1024 * 1024;

const port = z.number().int().min(1).max(65_535);
const encoder = new TextEncoder();

export const ServiceKindSchema = z.enum(SERVICE_KINDS);
export const NativeServiceIdSchema = z.string().regex(NATIVE_SERVICE_ID_PATTERN);
export const NativeServiceKindSchema = z.enum(NATIVE_SERVICE_KINDS);
export const NativeServiceStateSchema = z.enum(NATIVE_SERVICE_STATES);

export const SiteServiceNativeSchema = z.object({
  id: NativeServiceIdSchema,
  kind: NativeServiceKindSchema,
  state: NativeServiceStateSchema,
  port: port.nullable(),
});

export const ContainerRuntimeStateSchema = z.object({
  tool: z.enum(CONTAINER_TOOLS).nullable(),
  state: z.enum(['ready', 'notInstalled', 'daemonDown', 'noCompose']),
  version: z.string().max(64).nullable(),
});

export const SiteServicePortSchema = z.object({
  hostIp: z.string().max(64),
  published: port,
  target: port,
  loopback: z.boolean(),
});

export const SiteServiceSchema = z.object({
  name: ComposeServiceSchema,
  image: z.string().max(512).nullable(),
  state: z.enum(['running', 'starting', 'stopped', 'exited', 'unknown']),
  health: z.enum(['healthy', 'unhealthy', 'starting']).nullable(),
  ports: z.array(SiteServicePortSchema).max(32),
  wanted: z.boolean(),
  startedHere: z.boolean(),
});

/** A generated file holds one service of each kind, so few: there are five kinds. */
export const MAX_EXPOSED_UIS = 8;

export const SiteServiceExposedUiSchema = z.object({ service: ComposeServiceSchema, port });

export const SiteServicesSchema = z.object({
  runtime: ContainerRuntimeStateSchema,
  source: z.object({
    kind: z.enum(['recipe', 'project', 'generated', 'none']),
    file: z.string().min(1).max(4096).nullable(),
    sail: z.boolean(),
  }),
  services: z.array(SiteServiceSchema).max(MAX_SITE_SERVICES),
  loopbackOnly: z.enum(['enforced', 'notNeeded', 'unsupported']),
  native: z.array(SiteServiceNativeSchema).max(16).default([]),
  exposedUis: z.array(SiteServiceExposedUiSchema).max(MAX_EXPOSED_UIS).default([]),
});

/**
 * A `.env` line a service needs: shown with Copy, never written by {brand}. Never a secret: a secret-looking key is
 * empty. B8 (2.78.0): `hidden` marks a value the core holds and never sends, the local S3 secret key: the line comes
 * empty, a window shows it masked, and its Copy goes through sites.services.copyEnv.
 */
export interface ServiceEnvLine {
  key: string;
  value: string;
  hidden?: true;
}

/** The `.env` lines a generated service or a native instance needs (ServiceEnvLine). */
export const ServiceEnvLineSchema = z
  .object({
    key: z
      .string()
      .regex(/^[A-Z_][A-Z0-9_]*$/)
      .max(128),
    value: z.string().max(4096),
    hidden: z.literal(true).optional(),
  })
  .refine((line) => line.value === '' || !isSecretKeyName(line.key), 'A secret-looking key is shown empty')
  .refine((line) => line.hidden !== true || line.value === '', 'A hidden line comes without its value');

/**
 * `.env` lines as Copy puts them on the clipboard, one `KEY=value` a line: a value of plain characters as it is, any
 * other JSON-quoted. The window copies lines with nothing hidden itself; sites.services.copyEnv writes the same text
 * with the hidden values filled in (B8, 2.79.0).
 */
export const serviceEnvText = (lines: readonly Pick<ServiceEnvLine, 'key' | 'value'>[]): string =>
  lines
    .map(({ key, value }) => `${key}=${/^[\w.:/@-]*$/.test(value) ? value : JSON.stringify(value)}`)
    .join('\n');

/** One-shot `docker compose logs --tail`: container output stays in the window that asked, never on disk. */
export const SiteServiceLogsSchema = z.object({
  lines: z
    .array(utf8Text(8 * 1024, 'A log line'))
    .max(SERVICE_LOG_LINES)
    .refine(
      (lines) => lines.reduce((sum, line) => sum + encoder.encode(line).length, 0) <= SERVICE_LOG_BYTES,
      {
        message: `Log lines may be at most ${SERVICE_LOG_BYTES} bytes together`,
      },
    ),
  truncated: z.boolean(),
});

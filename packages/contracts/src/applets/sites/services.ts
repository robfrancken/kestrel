import { z } from 'zod';

import { isSecretKeyName } from '#contracts/projects';
import { utf8Text } from '#contracts/text';
import { ComposeServiceSchema } from './recipe';

// Local sites design §8 (WP 13.6, 2.28.0): a site's services through the user's own Docker Compose or Podman, never
// installed by {brand}. A missing runtime is a normal state with a message, not an error. Published ports are moved to
// 127.0.0.1 by an override file {brand} writes; a generated compose file binds 127.0.0.1 and holds no credentials.

export const SERVICE_KINDS = ['mysql', 'postgres', 'redis', 'mailpit'] as const;
export type ServiceKind = (typeof SERVICE_KINDS)[number];

// Phase 3 (2.32.0): native services, one instance per kind and line for the whole user (native.ts). Their kinds, states
// and ids live here because a site's Services tab lists the instances it uses.
export const NATIVE_SERVICE_KINDS = ['mysql', 'mariadb', 'postgres', 'redis', 'mailpit'] as const;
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

/** `<kind>-<line>`: mysql-8.4, postgres-18. */
export const NATIVE_SERVICE_ID_PATTERN = /^(?:mysql|mariadb|postgres|redis|mailpit)-\d{1,2}(?:\.\d{1,2})?$/;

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
});

/** The `.env` lines a generated service needs: shown with Copy, never written by {brand}. Never a secret. */
export const ServiceEnvLineSchema = z
  .object({
    key: z
      .string()
      .regex(/^[A-Z_][A-Z0-9_]*$/)
      .max(128),
    value: z.string().max(4096),
  })
  .refine((line) => line.value === '' || !isSecretKeyName(line.key), 'A secret-looking key is shown empty');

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

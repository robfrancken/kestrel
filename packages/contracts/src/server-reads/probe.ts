import { z } from 'zod';

// What a read-only probe of a Server finds (deploy Phase 2 plan §3.2, 2.31.0), shared by {applet.deploy} and
// {applet.monitor} (monitor applet design §4.13, 2.59.0). No field carries a sudo password: privileged reads run as
// root or `sudo -n`, or not at all. Every text field is capped: it is the server's own output.

/** `sudoPassword`: sudo exists but asks for a password, which {brand} never does (change sets refuse `sudoRequired`). */
export const SERVER_PRIVILEGES = ['root', 'sudo', 'sudoPassword', 'none'] as const;
export type ServerPrivilege = (typeof SERVER_PRIVILEGES)[number];

/** The services the Server page installs from Ubuntu's archive. */
export const SERVER_SERVICE_IDS = ['mysql', 'mariadb', 'postgresql', 'redis'] as const;
export type ServerServiceId = (typeof SERVER_SERVICE_IDS)[number];

export interface ServerPhp {
  version: string; // '8.3'
  fpm: 'active' | 'inactive' | 'missing';
  cliDefault: boolean; // `php` on PATH is this version
}

export interface ServerService {
  id: ServerServiceId;
  installed: boolean;
  active: boolean;
  version: string | null;
}

/**
 * deploy.servers.probe: read-only, with no sudo except what root or passwordless sudo allows. `supported` is Ubuntu
 * 24.04 or Debian 12; `home` is the SSH user's, where job run folders live; each tool is its version, or null when it
 * isn't installed. Every text field is capped: it is the server's own output.
 */
export interface ServerProbe {
  os: { id: string; version: string; pretty: string } | null;
  supported: boolean;
  uptimeSeconds: number;
  load: [number, number, number];
  memory: { totalKb: number; availableKb: number };
  disk: { totalKb: number; freeKb: number };
  privilege: ServerPrivilege;
  home: string;
  php: ServerPhp[];
  services: ServerService[];
  tools: { nginx: string | null; supervisor: string | null; certbot: string | null; ufw: string | null };
  probedAt: string;
}

// ── Schemas ──────────────────────────────────────────────────────────────────────────────────────────────────────

const iso = z.string();
const count = z.number().int().nonnegative();
const text = (max: number) => z.string().max(max);
/** A PHP minor version as the probe writes it: `8.3`. */
export const PHP_VERSION_PATTERN = /^\d{1,2}\.\d{1,2}$/;
const ABSOLUTE_PATH = /^(?:\/[A-Za-z0-9._-]+)+$/;

const absolutePath = z
  .string()
  .max(1024)
  .regex(ABSOLUTE_PATH)
  .refine((path) => !path.split('/').some((part) => part === '.' || part === '..'), 'No . or .. segment');

export const ServerPrivilegeSchema = z.enum(SERVER_PRIVILEGES);
export const ServerServiceIdSchema = z.enum(SERVER_SERVICE_IDS);

export const ServerPhpSchema = z.object({
  version: z.string().regex(PHP_VERSION_PATTERN),
  fpm: z.enum(['active', 'inactive', 'missing']),
  cliDefault: z.boolean(),
});

export const ServerServiceSchema = z.object({
  id: ServerServiceIdSchema,
  installed: z.boolean(),
  active: z.boolean(),
  version: text(64).nullable(),
});

const tool = text(64).nullable();

export const ServerProbeSchema = z.object({
  os: z.object({ id: text(64), version: text(64), pretty: text(256) }).nullable(),
  supported: z.boolean(),
  uptimeSeconds: count,
  load: z.tuple([z.number().nonnegative(), z.number().nonnegative(), z.number().nonnegative()]),
  memory: z.object({ totalKb: count, availableKb: count }),
  disk: z.object({ totalKb: count, freeKb: count }),
  privilege: ServerPrivilegeSchema,
  home: absolutePath,
  php: z.array(ServerPhpSchema).max(16),
  services: z.array(ServerServiceSchema).max(SERVER_SERVICE_IDS.length),
  tools: z.object({ nginx: tool, supervisor: tool, certbot: tool, ufw: tool }),
  probedAt: iso,
});

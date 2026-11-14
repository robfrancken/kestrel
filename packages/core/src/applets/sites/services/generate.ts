import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import path from 'node:path';

import { withBrand } from '@suite/brand';
import { SERVICE_KINDS, suiteError, type ServiceKind } from '@suite/contracts';
import type { LocalUiRoute } from '@suite/egress';

import { MAX_COMPOSE_BYTES } from '#core/containers/compose';
import type { LocalS3Keys } from '../native/s3-keys';
import { readTextNoFollow } from '#core/files/read';
import { parseEnv } from '#core/projects/detect';
import { freePortFrom, hiddenPort, PORT_RANGE, type PortProbe } from '../ports';
import { sitesError } from '../view';
import { GENERATED_COMPOSE } from './detect';
import { envLines, type EnvLine } from './env-lines';

// Plan §3.4 "Generated services" (WP 13.10b, SITES-12, Q3): the compose file {brand} writes for a folder that has none,
// in <dataDir>/sites/<siteId>/compose/, never in the repository. Official images at pinned tags, each with a named
// volume; every port on 127.0.0.1; no credentials (MySQL with an empty root password, Postgres with `trust`), so no
// .env secret is ever copied: the database name is the one value from .env, and only when it is a plain identifier.
// B8 (WP 13.25): S3 storage signs with the key pair the core made for this computer, so its service carries that pair
// in its environment: the file is the user's alone (0600 in a 0700 folder), and its comment says so.
// Each service is one line of JSON-quoted flow style, so the file needs no YAML library to write or to read back.
//
// #886's follow-up: a web UI (Mailpit's, RustFS's console) has no sign-in and doesn't check Host, so Docker publishes it
// on a hidden loopback port, and the router serves the advertised one in front of it with a Host check: its
// `x-router` entry, which Compose ignores, says which. A file written before is moved behind the router when the site's
// services start, only while it is still exactly what {brand} wrote: the hash under the marker says so (a file older
// than the hash must equal what this generator writes for the services it holds). A file the user edited is theirs.

/**
 * The images, pinned to tags at least 48 hours old when they were chosen (as dependencies are). B8: RustFS by its tag
 * and the multi-arch index digest Docker Hub published with it (2026-11-10), so the tag can't move under it.
 */
export const GENERATED_IMAGES: Readonly<Record<ServiceKind, string>> = {
  mysql: 'mysql:8.4.11',
  postgres: 'postgres:18.4',
  redis: 'redis:8.10.1',
  mailpit: 'axllent/mailpit:v1.31.6',
  s3: 'rustfs/rustfs:1.0.5@sha256:b81d16a90ee25bd9511280127ca1471788c6e874cf0f0da759645f46b2dc1d74',
};

interface Kind {
  /** The container ports, the first one what the .env lines name; each host port starts at the same number. */
  targets: readonly number[];
  /** Where the named volume mounts. */
  data: string;
  /** Of `targets`, the web UI's: published on a hidden port, behind the router. */
  ui?: number;
  /** Without a database, a MySQL or Postgres creates none of its own; S3 storage needs this computer's key pair. */
  environment(database: string | null, keys: LocalS3Keys | null): Record<string, string>;
}

const KINDS: Readonly<Record<ServiceKind, Kind>> = {
  mysql: {
    targets: [3306],
    data: '/var/lib/mysql',
    environment: (database) => ({
      MYSQL_ALLOW_EMPTY_PASSWORD: 'yes',
      ...(database === null ? {} : { MYSQL_DATABASE: database }),
    }),
  },
  postgres: {
    targets: [5432],
    // Postgres 18 keeps its data in a versioned folder under this one.
    data: '/var/lib/postgresql',
    environment: (database) => ({
      POSTGRES_HOST_AUTH_METHOD: 'trust',
      ...(database === null ? {} : { POSTGRES_DB: database }),
    }),
  },
  redis: { targets: [6379], data: '/data', environment: () => ({}) },
  // SMTP, then the web UI.
  mailpit: {
    targets: [1025, 8025],
    data: '/data',
    ui: 8025,
    environment: () => ({ MP_DATABASE: '/data/mailpit.db' }),
  },
  // B8: S3, then the console. This computer's key pair, no update check, and the console's CORS back to same-origin
  // only (the image allows every origin).
  s3: {
    targets: [9000, 9001],
    data: '/data',
    ui: 9001,
    environment: (_database, keys) => {
      if (keys === null) throw suiteError('INTERNAL', 'S3 storage is written with this computer’s key pair');
      return {
        RUSTFS_ACCESS_KEY: keys.accessKeyId,
        RUSTFS_SECRET_KEY: keys.secretAccessKey,
        RUSTFS_CHECK_UPDATE: 'false',
        RUSTFS_CONSOLE_CORS_ALLOWED_ORIGINS: '',
      };
    },
  },
};

const LOOPBACK_IP = '127.0.0.1';

export interface GeneratedPort {
  published: number;
  target: number;
  /** A web UI's advertised port, which the router serves in front of `published`, the hidden one. */
  router?: number;
}

/** One service of the generated file: what it is, its host ports, and the database a MySQL or Postgres creates. */
export interface GeneratedService {
  kind: ServiceKind;
  ports: GeneratedPort[];
  database: string | null;
}

/** A value as YAML flow style with JSON-quoted scalars, spaced as YAML wants it after `:` and `,`. */
function flow(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(flow).join(', ')}]`;
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}: ${flow(item)}`);
    return entries.length === 0 ? '{}' : `{ ${entries.join(', ')} }`;
  }
  return JSON.stringify(value);
}

const inKindOrder = (services: readonly GeneratedService[]): GeneratedService[] =>
  SERVICE_KINDS.flatMap((kind) => services.filter((service) => service.kind === kind));

const MARKER = withBrand(
  '# Written by {brand}: the site’s services, on 127.0.0.1 only and with no passwords. Adding services rewrites it.',
);
/** The line under the marker: the SHA-256 of everything after it. */
const HASH_LINE = /^# sha256 ([0-9a-f]{64})$/;

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const loopbackPort = (published: number, target: number): string => `${LOOPBACK_IP}:${published}:${target}`;

/**
 * The generated file's text: the services in SERVICE_KINDS order, each with its own named volume, under the marker and
 * the hash of what follows it. `keys`: this computer's S3 pair, needed when the file holds S3 storage.
 */
export function generatedCompose(
  services: readonly GeneratedService[],
  keys: LocalS3Keys | null = null,
): string {
  const body = composeBody(services, keys);
  return `${MARKER}\n# sha256 ${sha256(body)}\n${body}`;
}

/** What follows the marker and its hash: the comment S3 storage needs, the services and their volumes. */
function composeBody(services: readonly GeneratedService[], keys: LocalS3Keys | null): string {
  const ordered = inKindOrder(services);
  const lines = ordered.map(({ kind, ports, database }) => {
    const environment = KINDS[kind].environment(database, keys);
    const routed = ports.filter((port) => port.router !== undefined);
    const model = {
      image: GENERATED_IMAGES[kind],
      ...(Object.keys(environment).length === 0 ? {} : { environment }),
      ports: ports.map((port) => loopbackPort(port.published, port.target)),
      ...(routed.length === 0
        ? {}
        : { 'x-router': routed.map((port) => loopbackPort(port.router!, port.target)) }),
      volumes: [`${kind}:${KINDS[kind].data}`],
    };
    return `  ${JSON.stringify(kind)}: ${flow(model)}`;
  });
  return [
    ...(ordered.some((service) => service.kind === 's3')
      ? ['# S3 storage signs with the key pair made for this computer: keep this file to yourself.']
      : []),
    'services:',
    ...lines,
    'volumes:',
    ...ordered.map(({ kind }) => `  ${JSON.stringify(kind)}: {}`),
    '',
  ].join('\n');
}

/**
 * Whether a generated file is still exactly what {brand} wrote: its marker, then the hash of everything after it. A
 * file written before the hash was must be exactly what this generator writes for the services it holds, S3 storage's
 * pair included. A file the user edited is theirs: it is never written over.
 */
export function untouchedGenerated(text: string): boolean {
  const end = text.indexOf('\n');
  if (end === -1 || text.slice(0, end) !== MARKER) return false;
  const rest = text.slice(end + 1);
  const recorded = HASH_LINE.exec(rest.slice(0, rest.indexOf('\n')))?.[1];
  if (recorded !== undefined) return sha256(rest.slice(rest.indexOf('\n') + 1)) === recorded;
  try {
    return rest === composeBody(readGenerated(text), keysOf(text));
  } catch {
    // S3 storage without its pair: not what {brand} writes.
    return false;
  }
}

const PLAIN_DATABASE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const SERVICE_LINE = /^ {2}("[a-z][a-z0-9]*"): (\{.*\})$/;
const LOOPBACK_PORT = /^127\.0\.0\.1:(\d{1,5}):(\d{1,5})$/;

/** A list's `127.0.0.1:<host>:<container>` entries, each as its two numbers. */
const loopbackPorts = (list: unknown): { published: number; target: number }[] =>
  (Array.isArray(list) ? list : []).flatMap((entry: unknown) => {
    const numbers = typeof entry === 'string' ? LOOPBACK_PORT.exec(entry) : null;
    return numbers ? [{ published: Number(numbers[1]), target: Number(numbers[2]) }] : [];
  });

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A generated file's own one-line service entries, each kind's first; a line it can't read is skipped. */
function serviceEntries(text: string): { kind: ServiceKind; value: Record<string, unknown> }[] {
  const found: { kind: ServiceKind; value: Record<string, unknown> }[] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = SERVICE_LINE.exec(line);
    if (!match) continue;
    let kind: unknown;
    let value: unknown;
    try {
      kind = JSON.parse(match[1]!);
      value = JSON.parse(match[2]!);
    } catch {
      continue;
    }
    if (!SERVICE_KINDS.includes(kind as ServiceKind) || !isObject(value)) continue;
    if (!found.some((entry) => entry.kind === kind)) found.push({ kind: kind as ServiceKind, value });
  }
  return found;
}

/** S3 storage's key pair as a generated file holds it, so the file can be written again as it is; null without one. */
export function keysOf(text: string): LocalS3Keys | null {
  const value = serviceEntries(text).find((entry) => entry.kind === 's3')?.value;
  const environment = value !== undefined && isObject(value['environment']) ? value['environment'] : {};
  const accessKeyId = environment['RUSTFS_ACCESS_KEY'];
  const secretAccessKey = environment['RUSTFS_SECRET_KEY'];
  return typeof accessKeyId === 'string' && typeof secretAccessKey === 'string'
    ? { accessKeyId, secretAccessKey }
    : null;
}

/**
 * The services a generated file holds, in SERVICE_KINDS order: its own one-line entries only, each port that is on
 * 127.0.0.1, and the database it names. A line it can't read is skipped (the file is {brand}'s, so only a hand edit
 * makes one).
 */
export function readGenerated(text: string): GeneratedService[] {
  const found: GeneratedService[] = [];
  for (const { kind, value } of serviceEntries(text)) {
    // #886's follow-up: the web UI's advertised port, and only the UI's: the router fronts nothing else of a service.
    const ui = KINDS[kind].ui;
    const router = loopbackPorts(value['x-router']).find((port) => port.target === ui)?.published;
    const ports = loopbackPorts(value['ports']).map((port): GeneratedPort =>
      router === undefined || port.target !== ui ? port : { ...port, router },
    );
    const environment = isObject(value['environment']) ? value['environment'] : {};
    const database = environment['MYSQL_DATABASE'] ?? environment['POSTGRES_DB'];
    found.push({
      kind,
      ports,
      // Written again as it is read, so only a plain identifier: Compose would interpolate a `${…}`.
      database: typeof database === 'string' && PLAIN_DATABASE.test(database) ? database : null,
    });
  }
  return inKindOrder(found);
}

/** `.env`'s DB_DATABASE when it is a plain identifier (no quotes, spaces or `${…}`); else the slug, with `_`. */
export function databaseName(env: string | null, slug: string): string {
  const named = env === null ? undefined : parseEnv(env, ['DB_DATABASE']).DB_DATABASE;
  return named !== undefined && PLAIN_DATABASE.test(named) ? named : slug.replace(/-/g, '_');
}

export interface PortOptions {
  basePort: number;
  routerPort: number;
  probe: PortProbe;
}

/** A free port that `taken` (which gains it), the router port and sites.basePort's range leave: from `from`, or hidden. */
async function takePort(
  from: number | 'hidden',
  what: string,
  taken: Set<number>,
  { basePort, routerPort, probe }: PortOptions,
): Promise<number> {
  const avoided = (port: number) =>
    taken.has(port) || port === routerPort || (port >= basePort && port < basePort + PORT_RANGE);
  const port =
    from === 'hidden' ? await hiddenPort(avoided, probe) : await freePortFrom(from, avoided, probe);
  if (port === null) throw sitesError('IO_ERROR', `No port is free for ${what}`, 'portInUse');
  taken.add(port);
  return port;
}

/**
 * Services of `kinds`, each host port from its standard one up past `taken` (which gains it), the router port,
 * sites.basePort's range and ports `probe` finds busy; IO_ERROR `portInUse` when none near it is free. A web UI's port
 * is the router's, and Docker publishes the UI on a hidden one behind it.
 */
export async function newServices(
  kinds: readonly ServiceKind[],
  database: string,
  taken: Set<number>,
  options: PortOptions,
): Promise<GeneratedService[]> {
  const services: GeneratedService[] = [];
  for (const kind of kinds) {
    const ports: GeneratedPort[] = [];
    for (const target of KINDS[kind].targets) {
      const published = await takePort(target, `${kind} near ${target}`, taken, options);
      ports.push(
        target === KINDS[kind].ui
          ? {
              published: await takePort('hidden', `${kind}’s web UI`, taken, options),
              target,
              router: published,
            }
          : { published, target },
      );
    }
    services.push({ kind, ports, database: kind === 'mysql' || kind === 'postgres' ? database : null });
  }
  return services;
}

/**
 * `services` with each web UI behind the router: a UI port Docker publishes straight (a file written before #886's
 * follow-up) becomes the router's, and Docker publishes the UI on a hidden port past `taken` (which gains it). Null when
 * every UI already is.
 */
export async function behindRouter(
  services: readonly GeneratedService[],
  taken: Set<number>,
  options: PortOptions,
): Promise<GeneratedService[] | null> {
  let moved = false;
  const next: GeneratedService[] = [];
  for (const service of services) {
    const ports: GeneratedPort[] = [];
    for (const port of service.ports) {
      if (port.target !== KINDS[service.kind].ui || port.router !== undefined) {
        ports.push(port);
        continue;
      }
      moved = true;
      const hidden = await takePort('hidden', `${service.kind}’s web UI`, taken, options);
      ports.push({ published: hidden, target: port.target, router: port.published });
    }
    next.push({ ...service, ports });
  }
  return moved ? next : null;
}

/** The host ports a generated service holds: each published one, and a web UI's advertised port. */
export const generatedPorts = (service: GeneratedService): number[] =>
  service.ports.flatMap((port) => [port.published, ...(port.router === undefined ? [] : [port.router])]);

/** The router's routes to every site's generated web UIs, from their advertised ports to the hidden ones. */
export function generatedUiRoutes(found: ReadonlyMap<string, readonly GeneratedService[]>): LocalUiRoute[] {
  return [...found].flatMap(([siteId, services]) =>
    services.flatMap(({ kind, ports }) =>
      ports.flatMap((port) =>
        port.router === undefined
          ? []
          : [{ id: `generated:${siteId}:${kind}`, port: port.router, target: port.published }],
      ),
    ),
  );
}

/** Of a service named for a generated kind, the container port of its web UI, if it has one. */
export const uiTargetOf = (service: string): number | undefined =>
  (SERVICE_KINDS as readonly string[]).includes(service) ? KINDS[service as ServiceKind].ui : undefined;

/** Every site's generated services, by site id: the host ports they take, running or not. */
export async function everyGenerated(dataDir: string): Promise<Map<string, GeneratedService[]>> {
  const folder = path.join(dataDir, 'sites');
  const ids = await readdir(folder).catch(() => []);
  const found = new Map<string, GeneratedService[]>();
  for (const id of ids) {
    const text = await readTextNoFollow(
      path.join(folder, id, 'compose', GENERATED_COMPOSE),
      MAX_COMPOSE_BYTES,
    );
    if (text !== null) found.set(id, readGenerated(text));
  }
  return found;
}

/**
 * The `.env` lines a generated service needs: its host and port, and never a password (it has none). S3 storage's
 * secret key is a hidden line; its access key id is `accessKeyId`.
 */
export function generatedEnvLines(service: GeneratedService, accessKeyId: string | null = null): EnvLine[] {
  const port = service.ports[0]?.published ?? KINDS[service.kind].targets[0]!;
  return envLines(
    service.kind,
    port,
    service.kind === 'mysql' || service.kind === 'postgres' ? (service.database ?? '') : null,
    accessKeyId,
  );
}

/** What the box says a service will be: its image, its ports (a web UI's as the router serves it), and its database. */
export function describeGenerated(service: GeneratedService): string {
  const ports = service.ports.map((port) => `${LOOPBACK_IP}:${port.router ?? port.published}`).join(', ');
  const database = service.database === null ? '' : ` with database ${service.database}`;
  return `${service.kind} (${GENERATED_IMAGES[service.kind]}) on ${ports}${database}`;
}

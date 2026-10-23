import { readdir } from 'node:fs/promises';
import path from 'node:path';

import { withBrand } from '@suite/brand';
import { SERVICE_KINDS, type ServiceKind } from '@suite/contracts';

import { MAX_COMPOSE_BYTES } from '#core/containers/compose';
import { readTextNoFollow } from '#core/files/read';
import { parseEnv } from '#core/projects/detect';
import { PORT_RANGE, type PortProbe } from '../ports';
import { sitesError } from '../view';
import { GENERATED_COMPOSE } from './detect';

// Plan §3.4 "Generated services" (WP 13.10b, SITES-12, Q3): the compose file {brand} writes for a folder that has none,
// in <dataDir>/sites/<siteId>/compose/, never in the repository. Official images at pinned tags, each with a named
// volume; every port on 127.0.0.1; no credentials (MySQL with an empty root password, Postgres with `trust`), so no
// .env secret is ever copied: the database name is the one value from .env, and only when it is a plain identifier.
// Each service is one line of JSON-quoted flow style, so the file needs no YAML library to write or to read back.

/** The images, pinned to tags at least 48 hours old when they were chosen (as dependencies are). */
export const GENERATED_IMAGES: Readonly<Record<ServiceKind, string>> = {
  mysql: 'mysql:8.4.11',
  postgres: 'postgres:18.4',
  redis: 'redis:8.10.1',
  mailpit: 'axllent/mailpit:v1.31.6',
};

interface Kind {
  /** The container ports, the first one what the .env lines name; each host port starts at the same number. */
  targets: readonly number[];
  /** Where the named volume mounts. */
  data: string;
  /** Without a database, a MySQL or Postgres creates none of its own. */
  environment(database: string | null): Record<string, string>;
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
  mailpit: { targets: [1025, 8025], data: '/data', environment: () => ({ MP_DATABASE: '/data/mailpit.db' }) },
};

const LOOPBACK_IP = '127.0.0.1';

export interface GeneratedPort {
  published: number;
  target: number;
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

/** The generated file's text: the services in SERVICE_KINDS order, each with its own named volume. */
export function generatedCompose(services: readonly GeneratedService[]): string {
  const ordered = inKindOrder(services);
  const lines = ordered.map(({ kind, ports, database }) => {
    const environment = KINDS[kind].environment(database);
    const model = {
      image: GENERATED_IMAGES[kind],
      ...(Object.keys(environment).length === 0 ? {} : { environment }),
      ports: ports.map((port) => `${LOOPBACK_IP}:${port.published}:${port.target}`),
      volumes: [`${kind}:${KINDS[kind].data}`],
    };
    return `  ${JSON.stringify(kind)}: ${flow(model)}`;
  });
  return [
    withBrand(
      '# Written by {brand}: the site’s services, on 127.0.0.1 only and with no passwords. Adding services rewrites it.',
    ),
    'services:',
    ...lines,
    'volumes:',
    ...ordered.map(({ kind }) => `  ${JSON.stringify(kind)}: {}`),
    '',
  ].join('\n');
}

const PLAIN_DATABASE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const SERVICE_LINE = /^ {2}("[a-z]+"): (\{.*\})$/;
const LOOPBACK_PORT = /^127\.0\.0\.1:(\d{1,5}):(\d{1,5})$/;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The services a generated file holds, in SERVICE_KINDS order: its own one-line entries only, each port that is on
 * 127.0.0.1, and the database it names. A line it can't read is skipped (the file is {brand}'s, so only a hand edit
 * makes one).
 */
export function readGenerated(text: string): GeneratedService[] {
  const found: GeneratedService[] = [];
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
    if (found.some((service) => service.kind === kind)) continue;
    const ports = (Array.isArray(value['ports']) ? value['ports'] : []).flatMap((port: unknown) => {
      const numbers = typeof port === 'string' ? LOOPBACK_PORT.exec(port) : null;
      return numbers ? [{ published: Number(numbers[1]), target: Number(numbers[2]) }] : [];
    });
    const environment = isObject(value['environment']) ? value['environment'] : {};
    const database = environment['MYSQL_DATABASE'] ?? environment['POSTGRES_DB'];
    found.push({
      kind: kind as ServiceKind,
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

/** How many busy ports a host port moves past before giving up. */
const PORT_TRIES = 100;

/** The first port from `from` up that `avoid` leaves and `probe` finds free; null after PORT_TRIES busy ones. */
async function hostPort(
  from: number,
  avoid: (port: number) => boolean,
  probe: PortProbe,
): Promise<number | null> {
  let tries = 0;
  for (let port = from; port <= 65_535 && tries < PORT_TRIES; port += 1) {
    if (avoid(port)) continue;
    tries += 1;
    if (await probe(port)) return port;
  }
  return null;
}

/**
 * Services of `kinds`, each host port from its standard one up past `taken` (which gains it), the router port,
 * sites.basePort's range and ports `probe` finds busy; IO_ERROR `portInUse` when none near it is free.
 */
export async function newServices(
  kinds: readonly ServiceKind[],
  database: string,
  taken: Set<number>,
  options: { basePort: number; routerPort: number; probe: PortProbe },
): Promise<GeneratedService[]> {
  const { basePort, routerPort, probe } = options;
  const avoided = (port: number) =>
    taken.has(port) || port === routerPort || (port >= basePort && port < basePort + PORT_RANGE);
  const services: GeneratedService[] = [];
  for (const kind of kinds) {
    const ports: GeneratedPort[] = [];
    for (const target of KINDS[kind].targets) {
      const published = await hostPort(target, avoided, probe);
      if (published === null)
        throw sitesError('IO_ERROR', `No port near ${target} is free for ${kind}`, 'portInUse');
      taken.add(published);
      ports.push({ published, target });
    }
    services.push({ kind, ports, database: kind === 'mysql' || kind === 'postgres' ? database : null });
  }
  return services;
}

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

/** The `.env` lines a generated service needs: its host and port, and never a password (it has none). */
export function envLines(service: GeneratedService): { key: string; value: string }[] {
  const port = String(service.ports[0]?.published ?? KINDS[service.kind].targets[0]);
  switch (service.kind) {
    case 'mysql':
    case 'postgres':
      return [
        { key: 'DB_CONNECTION', value: service.kind === 'mysql' ? 'mysql' : 'pgsql' },
        { key: 'DB_HOST', value: LOOPBACK_IP },
        { key: 'DB_PORT', value: port },
        { key: 'DB_DATABASE', value: service.database ?? '' },
        { key: 'DB_USERNAME', value: service.kind === 'mysql' ? 'root' : 'postgres' },
        { key: 'DB_PASSWORD', value: '' },
      ];
    case 'redis':
      return [
        { key: 'REDIS_HOST', value: LOOPBACK_IP },
        { key: 'REDIS_PORT', value: port },
      ];
    case 'mailpit':
      return [
        { key: 'MAIL_MAILER', value: 'smtp' },
        { key: 'MAIL_HOST', value: LOOPBACK_IP },
        { key: 'MAIL_PORT', value: port },
      ];
  }
}

/** What the box says a service will be: its image, its ports, and the database it creates. */
export function describeGenerated(service: GeneratedService): string {
  const ports = service.ports.map((port) => `${LOOPBACK_IP}:${port.published}`).join(', ');
  const database = service.database === null ? '' : ` with database ${service.database}`;
  return `${service.kind} (${GENERATED_IMAGES[service.kind]}) on ${ports}${database}`;
}

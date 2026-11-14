import { brand } from '@suite/brand';
import {
  LOCAL_S3_REGION,
  suiteError,
  type NativeService,
  type NativeServiceKind,
  type ServiceEnvLine,
  type SiteServiceNative,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { requireApproval } from '#mock-core/runtime/protection';
import type { MockState } from '#mock-core/runtime/state';
import { installedOf } from './managed';
import { later, phase3Of } from './phase3-state';
import { folderOf, sitesError, sitesOf } from './store';

// Native services in the mock (local sites design §8, Phase 3 plan §3.3): one loopback instance per kind and line for
// every site, from managed runtimes. The mock is a Mac: MariaDB and Redis have no upstream build here, so they are
// unavailable and a site uses Compose services for them. RustFS has an Apple-silicon build, so S3 is available (B8).

interface Definition {
  id: string;
  kind: NativeServiceKind;
  line: string;
  available: boolean;
  port: number;
  uiPort: number | null;
  driver: string | null; // the .env DB_CONNECTION a site uses it with
}

const DEFINITIONS: readonly Definition[] = [
  { id: 'mysql-8.4', kind: 'mysql', line: '8.4', available: true, port: 3306, uiPort: null, driver: 'mysql' },
  {
    id: 'mariadb-11.8',
    kind: 'mariadb',
    line: '11.8',
    available: false,
    port: 3306,
    uiPort: null,
    driver: 'mariadb',
  },
  {
    id: 'postgres-18',
    kind: 'postgres',
    line: '18',
    available: true,
    port: 5432,
    uiPort: null,
    driver: 'pgsql',
  },
  { id: 'redis-9', kind: 'redis', line: '9', available: false, port: 6379, uiPort: null, driver: null },
  { id: 'mailpit-1', kind: 'mailpit', line: '1', available: true, port: 1025, uiPort: 8025, driver: null },
  { id: 's3-1', kind: 's3', line: '1', available: true, port: 9000, uiPort: 9001, driver: null },
];

const LOG_LINES: Record<NativeServiceKind, readonly string[]> = {
  mysql: ['[System] [MY-010931] [Server] /mysqld: ready for connections. Bind-address: 127.0.0.1 port: 3306'],
  mariadb: ['[Note] mariadbd: ready for connections.'],
  postgres: [
    'LOG:  listening on IPv4 address "127.0.0.1", port 5432',
    'LOG:  database system is ready to accept connections',
  ],
  redis: ['* Ready to accept connections tcp'],
  mailpit: ['[smtpd] starting on 127.0.0.1:1025', '[http] starting on http://127.0.0.1:8025'],
  s3: [
    'RustFS Http API: http://127.0.0.1:9000',
    'RustFS Console: http://127.0.0.1:9001/rustfs/console/index.html',
  ],
};

function definitionOf(id: string): Definition {
  const definition = DEFINITIONS.find((d) => d.id === id);
  if (!definition) throw suiteError('NOT_FOUND', `No native service ${id}`);
  return definition;
}

/** The access key id of the mock's own local S3 pair (B8, 2.78.0): the core makes one per computer. */
const MOCK_S3_ACCESS_KEY_ID = 'AKMOCKLOCALS3KEY0001';

/**
 * An S3 service's `.env` lines, native or generated (B8): this computer's access key id, its secret key as a hidden
 * line, and a bucket for the user to fill.
 */
export const s3EnvLines = (port: number): ServiceEnvLine[] => [
  { key: 'AWS_ACCESS_KEY_ID', value: MOCK_S3_ACCESS_KEY_ID },
  { key: 'AWS_SECRET_ACCESS_KEY', value: '', hidden: true },
  { key: 'AWS_DEFAULT_REGION', value: LOCAL_S3_REGION },
  { key: 'AWS_BUCKET', value: '' },
  { key: 'AWS_ENDPOINT', value: `http://127.0.0.1:${port}` },
  { key: 'AWS_USE_PATH_STYLE_ENDPOINT', value: 'true' },
];

/**
 * sites.services.copyEnv (2.78.0): the core fills each hidden line it holds a value for, the S3 secret key, and hands
 * the text to main's clipboard. The mock has no main, so it goes nowhere; a hidden key it holds nothing for is refused.
 */
export function copyEnv(lines: readonly ServiceEnvLine[]): { copied: boolean } {
  const unknown = lines.find((line) => line.hidden === true && line.key !== 'AWS_SECRET_ACCESS_KEY');
  if (unknown) throw suiteError('INVALID_INPUT', `There is no value to copy for ${unknown.key}`);
  return { copied: true };
}

function envOf(definition: Definition, port: number): ServiceEnvLine[] {
  switch (definition.kind) {
    case 'mysql':
    case 'mariadb':
    case 'postgres':
      return [
        { key: 'DB_CONNECTION', value: definition.driver ?? definition.kind },
        { key: 'DB_HOST', value: '127.0.0.1' },
        { key: 'DB_PORT', value: String(port) },
        { key: 'DB_USERNAME', value: definition.kind === 'postgres' ? 'postgres' : 'root' },
        { key: 'DB_PASSWORD', value: '' },
      ];
    case 'redis':
      return [
        { key: 'REDIS_HOST', value: '127.0.0.1' },
        { key: 'REDIS_PORT', value: String(port) },
      ];
    case 'mailpit':
      return [
        { key: 'MAIL_MAILER', value: 'smtp' },
        { key: 'MAIL_HOST', value: '127.0.0.1' },
        { key: 'MAIL_PORT', value: String(port) },
      ];
    case 's3':
      return s3EnvLines(port);
  }
}

/** The sites whose .env points at this instance: a loopback database host on its port and driver. */
function usersOf(mock: MockState, definition: Definition, port: number): string[] {
  if (definition.driver === null) return [];
  return [...sitesOf(mock).records.values()]
    .filter((record) => {
      const database = folderOf(mock, record)?.database;
      return database?.loopback === true && database.port === port && database.driver === definition.driver;
    })
    .map((record) => record.id);
}

function viewOf(mock: MockState, definition: Definition): NativeService {
  const record = phase3Of(mock).native.get(definition.id);
  const runtime = definition.available ? installedOf(mock, definition.kind, definition.line) : null;
  const port = record?.port ?? definition.port;
  const uiPort = record?.uiPort ?? definition.uiPort;
  const state = runtime === null ? 'notInstalled' : (record?.state ?? 'stopped');
  return {
    id: definition.id,
    kind: definition.kind,
    line: definition.line,
    version: runtime?.version ?? null,
    available: definition.available,
    state,
    port: definition.available ? port : null,
    uiPort: definition.available ? uiPort : null,
    dataBytes: runtime === null ? null : 48_000_000,
    problem: definition.available && runtime === null ? 'serviceNotInstalled' : null,
    usedBy: usersOf(mock, definition, port),
    env: envOf(definition, port),
    unread: definition.kind === 'mailpit' && state === 'running' ? 3 : null,
  };
}

export const listNative = (mock: MockState): NativeService[] => DEFINITIONS.map((d) => viewOf(mock, d));

/** The native instances a site uses, for its Services tab. */
export function nativeOf(mock: MockState, siteId: string): SiteServiceNative[] {
  return listNative(mock)
    .filter((service) => service.usedBy.includes(siteId))
    .map(({ id, kind, state, port }) => ({ id, kind, state, port }));
}

function setState(mock: MockState, definition: Definition, state: NativeService['state']): void {
  phase3Of(mock).native.set(definition.id, { state, port: definition.port, uiPort: definition.uiPort });
  mock.events.broadcast('sites.native.changed', { id: definition.id });
}

export async function startNative(
  mock: MockState,
  id: string,
  origin: OriginPort,
  signal: AbortSignal,
): Promise<NativeService> {
  const definition = definitionOf(id);
  if (!definition.available)
    throw sitesError(
      'INVALID_INPUT',
      `${definition.kind} has no build for this computer: use a Compose service`,
      'notAvailableHere',
    );
  if (installedOf(mock, definition.kind, definition.line) === null)
    throw sitesError(
      'INVALID_INPUT',
      `Install ${definition.kind} ${definition.line} first`,
      'serviceNotInstalled',
    );
  await requireApproval(
    mock,
    {
      applet: 'sites',
      riskClass: 'execute',
      target: id,
      context: { tag: 'local', name: brand.name },
      summary: `Start ${id} on 127.0.0.1`,
    },
    origin,
    signal,
  );
  setState(mock, definition, 'starting');
  later(phase3Of(mock).timers, mock.scenario.stepMs * 3, () => {
    if (phase3Of(mock).native.get(id)?.state === 'starting') setState(mock, definition, 'running');
  });
  return viewOf(mock, definition);
}

export function stopNative(mock: MockState, id: string): NativeService {
  const definition = definitionOf(id);
  if (phase3Of(mock).native.has(id)) setState(mock, definition, 'stopped');
  return viewOf(mock, definition);
}

export function nativeLogs(mock: MockState, id: string, tail = 200): { lines: string[]; truncated: boolean } {
  const definition = definitionOf(id);
  const lines = phase3Of(mock).native.has(id) ? LOG_LINES[definition.kind] : [];
  return { lines: [...lines.slice(-tail)], truncated: lines.length > tail };
}

export async function removeNative(
  mock: MockState,
  params: { id: string; data: boolean; typed?: string },
  origin: OriginPort,
  signal: AbortSignal,
): Promise<void> {
  const definition = definitionOf(params.id);
  if (params.data) {
    if (params.typed !== params.id) throw suiteError('INVALID_INPUT', `Type ${params.id} to delete its data`);
    await requireApproval(
      mock,
      {
        applet: 'sites',
        riskClass: 'destructive',
        target: params.id,
        context: { tag: 'local', name: brand.name },
        summary: `Delete ${params.id} and its data`,
      },
      origin,
      signal,
    );
  }
  phase3Of(mock).native.delete(definition.id);
  mock.events.broadcast('sites.native.changed', { id: definition.id });
}

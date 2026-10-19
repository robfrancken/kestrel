import { suiteError, type ConnectionConfig, type EngineId, type ToolStatus } from '@suite/contracts';

import type { CoreServices } from '#core/services';
import {
  compatibility,
  locateTool,
  parseVersion,
  realFileSystem,
  serverMajor,
  TOOL_PATHS_SETTING,
  toolVersion,
  type ToolSearch,
} from './detect';

// transfer.tools (spec 02 §5.19): each tool an engine's backup and restore use, with its path, version and whether
// it suits the server.

/** Dump tools first, then restore tools; for MariaDB its own names first, MySQL's as the fallback. */
const TOOLS: Record<string, { dump: string[]; restore: string[] }> = {
  postgres: { dump: ['pg_dump'], restore: ['pg_restore', 'psql'] },
  mysql: { dump: ['mysqldump'], restore: ['mysql'] },
  mariadb: { dump: ['mariadb-dump', 'mysqldump'], restore: ['mariadb', 'mysql'] },
};

export const toolsOf = (engine: EngineId): { dump: string[]; restore: string[] } =>
  TOOLS[engine] ?? { dump: [], restore: [] };

export function configOf(services: CoreServices, connectionId: string): ConnectionConfig {
  const config = services.store.connections.get(connectionId);
  if (!config) throw suiteError('NOT_FOUND', `Connection ${connectionId} not found`);
  return config;
}

/** Where tools are looked for: the setting, PATH, then the OS's install locations. */
export function toolSearch(services: CoreServices, overrides: Partial<ToolSearch> = {}): ToolSearch {
  return {
    toolPaths: services.store.settings.get()['transfer.toolPaths'],
    pathEnv: process.env['PATH'],
    platform: process.platform,
    fs: realFileSystem,
    ...(process.env['ProgramFiles'] ? { programFiles: process.env['ProgramFiles'] } : {}),
    ...overrides,
  };
}

export async function toolStatus(
  name: string,
  file: string | null,
  server: number | null,
  engine?: EngineId,
): Promise<ToolStatus> {
  if (file === null)
    return {
      name,
      path: null,
      version: null,
      compatible: null,
      note: `${name} was not found. Install it, or set its path in Settings.`,
    };
  const text = await toolVersion(file);
  if (text === null)
    return { name, path: file, version: null, compatible: null, note: `${file} --version failed.` };
  const { compatible, note } = compatibility(name, parseVersion(text).major, server, engine, text);
  return { name, path: file, version: text, compatible, ...(note ? { note } : {}) };
}

export async function toolStatuses(
  services: CoreServices,
  connectionId: string,
  overrides: Partial<ToolSearch> = {},
): Promise<ToolStatus[]> {
  const config = configOf(services, connectionId);
  const { dump, restore } = toolsOf(config.engine);
  const info = services.connections.info(connectionId);
  const server = info ? serverMajor(config.engine, info.serverVersionNumber) : null;
  const search = toolSearch(services, overrides);
  return Promise.all(
    [...dump, ...restore].map((name) => toolStatus(name, locateTool(name, search), server, config.engine)),
  );
}

/**
 * The first of `names` that is installed and suits the server. TOOL_NOT_FOUND when none is installed, TOOL_FAILED
 * when the only ones found don't suit the server.
 */
export async function chooseTool(
  services: CoreServices,
  connectionId: string,
  names: string[],
): Promise<{ name: string; path: string; version: string | null }> {
  const config = configOf(services, connectionId);
  const info = services.connections.info(connectionId);
  const server = info ? serverMajor(config.engine, info.serverVersionNumber) : null;
  const search = toolSearch(services);
  let tooOld: ToolStatus | null = null;
  for (const name of names) {
    const status = await toolStatus(name, locateTool(name, search), server, config.engine);
    if (status.path === null) continue;
    if (status.compatible === false) {
      tooOld ??= status;
      continue;
    }
    return { name, path: status.path, version: status.version };
  }
  if (tooOld) throw suiteError('TOOL_FAILED', tooOld.note ?? `${tooOld.name} doesn't suit this server`);
  throw suiteError('TOOL_NOT_FOUND', `${names.join(' or ')} was not found`, {
    hint: `Install it, or set its path in ${TOOL_PATHS_SETTING}.`,
  });
}

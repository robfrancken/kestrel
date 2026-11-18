import {
  isSuiteError,
  suiteError,
  type ConnectionConfig,
  type EngineId,
  type ToolStatus,
  toolData,
} from '@suite/contracts';

import { ensureProgramApproved, type ProgramContext, type ProgramUse } from '#core/programs/approve';
import type { CoreServices } from '#core/services';
import {
  compatibility,
  findTool,
  parseVersion,
  realFileSystem,
  serverMajor,
  TOOL_PATHS_SETTING,
  toolVersion,
  type ToolSearch,
} from './detect';

// transfer.tools (spec 02 §5.19): each tool an engine's backup and restore use, with its path, version and whether
// it suits the server. ROB-121: a tool at a path the user configured runs nothing, not even `--version`, before the user
// approved it in main's "Run a program?" box, on the asking window; a tool found on PATH or in an install folder never
// asks.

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

/** Which box a tool is approved in: a backup's or a restore's. */
type ToolUse = Extract<ProgramUse['use'], 'dumpTool' | 'restoreTool'>;

/**
 * The tool's path once it may run: one the user configured only after they approved it (rejecting as
 * `ensureProgramApproved` does), one found elsewhere at once. Null when it is nowhere to be found.
 */
async function approvedTool(
  services: CoreServices,
  name: string,
  use: ToolUse,
  search: ToolSearch,
  context: ProgramContext,
): Promise<string | null> {
  const found = findTool(name, search);
  if (found?.configured)
    await ensureProgramApproved({ use, name, program: found.file, args: [] }, context, services);
  return found?.file ?? null;
}

/**
 * Each tool's status. The boxes come one at a time, in the list's order; a tool the user didn't approve runs nothing
 * and shows as not found, with the reason ("Run a program? was declined for pg_dump") as its note.
 */
export async function toolStatuses(
  services: CoreServices,
  connectionId: string,
  context: ProgramContext,
  overrides: Partial<ToolSearch> = {},
): Promise<ToolStatus[]> {
  const config = configOf(services, connectionId);
  const { dump, restore } = toolsOf(config.engine);
  const info = services.connections.info(connectionId);
  const server = info ? serverMajor(config.engine, info.serverVersionNumber) : null;
  const search = toolSearch(services, overrides);
  const uses: [string, ToolUse][] = [
    ...dump.map((name): [string, ToolUse] => [name, 'dumpTool']),
    ...restore.map((name): [string, ToolUse] => [name, 'restoreTool']),
  ];
  // toolStatus never rejects, so a version check runs on while the next box is open.
  const statuses: Promise<ToolStatus>[] = [];
  for (const [name, use] of uses) {
    try {
      const file = await approvedTool(services, name, use, search, context);
      statuses.push(toolStatus(name, file, server, config.engine));
    } catch (error) {
      if (!isSuiteError(error) || error.code === 'CANCELLED') throw error;
      statuses.push(
        Promise.resolve({ name, path: null, version: null, compatible: null, note: error.message }),
      );
    }
  }
  return Promise.all(statuses);
}

/**
 * The first of `names` that is installed and suits the server, approved for `use`. TOOL_NOT_FOUND when none is
 * installed, TOOL_FAILED when the only ones found don't suit the server; a configured one the user doesn't approve
 * rejects as `ensureProgramApproved` does, and nothing runs.
 */
export async function chooseTool(
  services: CoreServices,
  connectionId: string,
  names: string[],
  use: ToolUse,
  context: ProgramContext,
): Promise<{ name: string; path: string; version: string | null }> {
  const config = configOf(services, connectionId);
  const info = services.connections.info(connectionId);
  const server = info ? serverMajor(config.engine, info.serverVersionNumber) : null;
  const search = toolSearch(services);
  let tooOld: ToolStatus | null = null;
  for (const name of names) {
    const file = await approvedTool(services, name, use, search, context);
    const status = await toolStatus(name, file, server, config.engine);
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
    data: { ...toolData(names[0] ?? '') },
  });
}

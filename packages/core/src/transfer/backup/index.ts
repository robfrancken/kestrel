import { randomBytes } from 'node:crypto';
import { rename } from 'node:fs/promises';
import path from 'node:path';

import { suiteError, type BackupOptions } from '@suite/contracts';

import { savedGrantsOf } from '#core/files';
import { engineUsesFile, requireDatabaseFile } from '#core/runtime/connection-files';
import type { CoreServices, JobHandle, OriginPort } from '#core/services';
import { throwIfCancelled } from '../common';
import { ioError, removeQuietly, requireFolder } from '../io';
import { runToolInJob, toolTempDir } from '../tools/job';
import { pgEnvironment, withMysqlOptionFile, type ToolEndpoint } from '../tools/secrets';
import { chooseTool, configOf, toolsOf } from '../tools/status';
import { dumpToolFlags, mysqlDumpArgs } from './mysql';
import { pgDumpArgs } from './postgres';
import { backupSqlite } from './sqlite';

// transfer.backup (spec 02 §5.19, WP 2.5 item 5): pg_dump, mysqldump or mariadb-dump through the tool endpoint (the
// SSH tunnel when there is one), or SQLite's online backup; written to a temporary file renamed into place. The dump
// itself runs in dumpWithTool, which takes a running job, so snapshots run it inside their own (WP 13.19a).

export interface BackupParams {
  connectionId: string;
  database: string | null;
  filePath: string;
  options: BackupOptions;
}

const tempNear = (file: string): string =>
  path.join(path.dirname(file), `.${path.basename(file)}.${randomBytes(6).toString('hex')}.part`);

/** `signal`: the request's, which closes a "Run a program?" box for the dump tool when the window goes away. */
export async function startBackup(
  services: CoreServices,
  params: BackupParams,
  origin: OriginPort,
  signal?: AbortSignal,
): Promise<{ jobId: string }> {
  const { connectionId, filePath, options } = params;
  const config = configOf(services, connectionId);
  // ROB-121: the database file of an engine that opens one, the one the user chose (by its real path), before anything
  // is touched. Only SQLite's file goes to SQLite's backup (ROB-138): another such engine has no backup yet.
  const source = engineUsesFile(services.drivers, config.engine)
    ? await requireDatabaseFile(config, savedGrantsOf(services))
    : null;
  await requireFolder(path.dirname(filePath));
  const title = `Back up ${config.name} to ${path.basename(filePath)}`;

  if (config.engine === 'sqlite' && source !== null) {
    const info = services.jobs.start('backup', { connectionId, title, origin }, async (job) => {
      const { pages, pageSize } = await backupSqlite(source, filePath, job.signal, (done, total, size) =>
        job.progress({ processed: done * size, total: total * size, unit: 'bytes' }),
      );
      return { summary: `${(pages * pageSize).toLocaleString('en')} bytes backed up`, outputPath: filePath };
    });
    return { jobId: info.jobId };
  }

  const { dump } = toolsOf(config.engine);
  if (dump.length === 0) throw suiteError('UNSUPPORTED', `Backup is not available for ${config.engine}`);
  const endpoint = await services.connections.toolEndpoint(connectionId, params.database, origin);
  const tool = await chooseTool(services, connectionId, dump, 'dumpTool', {
    windowId: origin.windowId,
    signal,
  });
  const database = params.database ?? endpoint.database;
  if (database === null && config.engine !== 'postgres')
    throw suiteError('INVALID_INPUT', 'Choose the database to back up');

  const info = services.jobs.start('backup', { connectionId, title, origin }, async (job) => {
    await dumpWithTool(services, job, { engine: config.engine, tool, endpoint, database, options, filePath });
    return { summary: `${database ?? config.name} backed up with ${tool.name}`, outputPath: filePath };
  });
  return { jobId: info.jobId };
}

/** What dumpWithTool runs: the engine's dump tool, chosen, through the tool endpoint. */
export interface ToolDump {
  engine: string;
  tool: { name: string; path: string; version: string | null };
  endpoint: ToolEndpoint;
  database: string | null;
  options: BackupOptions;
  filePath: string;
}

/**
 * A dump to `filePath` with pg_dump, mysqldump or mariadb-dump, written to a temporary file beside it and renamed into
 * place, inside a job that is already running (capture and snapshot design §15, WP 13.19a): transfer.backup's job and a
 * snapshot's both run it.
 */
export async function dumpWithTool(services: CoreServices, job: JobHandle, dump: ToolDump): Promise<void> {
  const { engine, tool, endpoint, database, options, filePath } = dump;
  const temp = tempNear(filePath);
  try {
    if (engine === 'postgres') {
      await runToolInJob(
        services,
        job,
        {
          name: tool.name,
          command: tool.path,
          args: pgDumpArgs(endpoint, database, options, temp),
          env: pgEnvironment(endpoint, job.jobId),
          secrets: [endpoint.password],
        },
        { outputFile: temp, total: null },
      );
    } else {
      const client = tool.name.startsWith('mariadb') ? 'mariadb' : 'mysql';
      await withMysqlOptionFile(await toolTempDir(services), endpoint, client, (optionFile) =>
        runToolInJob(
          services,
          job,
          {
            name: tool.name,
            command: tool.path,
            args: mysqlDumpArgs(optionFile, endpoint, database!, options, temp, dumpToolFlags(engine, tool)),
            env: {},
            secrets: [endpoint.password],
          },
          { outputFile: temp, total: null },
        ),
      );
    }
    throwIfCancelled(job.signal);
    await rename(temp, filePath).catch((error: unknown) => {
      throw ioError(error, `Saving ${filePath}`);
    });
  } finally {
    await removeQuietly(temp);
  }
}

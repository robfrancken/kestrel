import { execFile } from 'node:child_process';
import path from 'node:path';

import { locateTool, realFileSystem } from '../../transfer/tools/detect';

// The docker CLI for detection and the docker runner: PATH, then the usual install folders (a GUI app's PATH is short).

const COMPOSE_FILES = ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml'];

export function dockerBinary(): string | null {
  return locateTool('docker', {
    toolPaths: {},
    pathEnv: process.env['PATH'],
    platform: process.platform,
    fs: realFileSystem,
  });
}

/** Whether `folder` has a Compose file under one of its default names. */
export function hasComposeFile(folder: string): boolean {
  return COMPOSE_FILES.some((name) => realFileSystem.isFile(path.join(folder, name)));
}

export interface CommandResult {
  code: number | null;
  stdout: string;
}

/** Runs a command with argv only (no shell); never rejects. */
export function runCommand(
  file: string,
  args: readonly string[],
  options: { cwd?: string; timeoutMs: number },
): Promise<CommandResult> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { cwd: options.cwd, timeout: options.timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        const code = error ? (typeof error.code === 'number' ? error.code : null) : 0;
        resolve({ code, stdout: String(stdout) });
      },
    );
  });
}

/** `docker compose [-f file]` arguments. */
export const composeArgs = (composeFile: string | null): string[] =>
  composeFile === null ? ['compose'] : ['compose', '-f', composeFile];

/** The services of the folder's Compose project; [] without a Compose file, without docker, or on any failure. */
export async function dockerServices(folder: string): Promise<string[]> {
  if (!hasComposeFile(folder)) return [];
  const docker = dockerBinary();
  if (docker === null) return [];
  const result = await runCommand(docker, ['compose', 'config', '--services'], {
    cwd: folder,
    timeoutMs: 10_000,
  });
  if (result.code !== 0) return [];
  return result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

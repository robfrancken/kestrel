import { isAbsolute, posix, win32 } from 'node:path';
import { parseArgs as parseNodeArgs } from 'node:util';

import { LocalPathSchema } from './bridge-client';

export interface Args {
  /** The app's data folder: `bridge.json` is in its `mcp/` folder. */
  dataDir: string;
  /** `--project`: the folder to scope by when the client offers no roots (plan §3.1.5). */
  project: string | null;
}

/**
 * `suite-mcp --data-dir <path> [--project <path>]`; anything else is refused. Paths resolve against `cwd`. The data
 * folder must be local: never a network share or a `\\?\` or `\\.\` device path (review of #425).
 */
export function parseArgs(
  argv: readonly string[],
  cwd: string,
  platform: NodeJS.Platform = process.platform,
): Args {
  const paths = platform === 'win32' ? win32 : posix;
  const { values } = parseNodeArgs({
    args: [...argv],
    options: { 'data-dir': { type: 'string' }, project: { type: 'string' } },
    strict: true,
    allowPositionals: false,
  });
  const dataDir = values['data-dir'];
  if (!dataDir) throw new Error('Usage: --data-dir <the app data folder> [--project <folder>]');
  const resolved = paths.resolve(cwd, dataDir);
  if (!LocalPathSchema.safeParse(resolved).success)
    throw new Error('--data-dir must be a local folder, not a network share or a device path.');
  return { dataDir: resolved, project: values.project ? paths.resolve(cwd, values.project) : null };
}

/** The folder to scope by when the client's roots name none in a Project: `--project`, `CLAUDE_PROJECT_DIR`, the cwd. */
export function fallbackRoot(
  args: Pick<Args, 'project'>,
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
): string {
  const claude = env.CLAUDE_PROJECT_DIR;
  return args.project ?? (claude && isAbsolute(claude) ? claude : cwd);
}

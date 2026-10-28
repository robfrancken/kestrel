import { isAbsolute, resolve } from 'node:path';
import { parseArgs as parseNodeArgs } from 'node:util';

export interface Args {
  /** The app's data folder: `bridge.json` is in its `mcp/` folder. */
  dataDir: string;
  /** `--project`: the folder to scope by when the client offers no roots (plan §3.1.5). */
  project: string | null;
}

/** `suite-mcp --data-dir <path> [--project <path>]`; anything else is refused. Paths resolve against `cwd`. */
export function parseArgs(argv: readonly string[], cwd: string): Args {
  const { values } = parseNodeArgs({
    args: [...argv],
    options: { 'data-dir': { type: 'string' }, project: { type: 'string' } },
    strict: true,
    allowPositionals: false,
  });
  const dataDir = values['data-dir'];
  if (!dataDir) throw new Error('Usage: --data-dir <the app data folder> [--project <folder>]');
  return { dataDir: resolve(cwd, dataDir), project: values.project ? resolve(cwd, values.project) : null };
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

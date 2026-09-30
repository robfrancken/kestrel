import path from 'node:path';

export interface DataDirInput {
  env: Record<string, string | undefined>;
  isPackaged: boolean;
  appPath: string;
  defaultUserData: string;
}

/**
 * Where the app keeps its data (spec 01-architecture.md §8).
 * FREETABLE_DATA_DIR wins. Unpackaged (dev) builds use `<worktree>/.freetable-dev`, so parallel worktrees never share state.
 */
export function resolveDataDir({ env, isPackaged, appPath, defaultUserData }: DataDirInput): string {
  const override = env['FREETABLE_DATA_DIR']?.trim();
  if (override) return path.resolve(override);
  if (!isPackaged) return path.resolve(appPath, '..', '..', '.freetable-dev');
  return defaultUserData;
}

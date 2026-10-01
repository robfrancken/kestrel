/**
 * Environment for launching Electron as an app in tests. Editors and tools built on Electron (VS Code, Superset…)
 * often export ELECTRON_RUN_AS_NODE=1, which would make Electron start as plain Node.
 */
export function appEnv(dataDir: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RUN_AS_NODE') env[key] = value;
  }
  env['FREETABLE_DATA_DIR'] = dataDir;
  return env;
}

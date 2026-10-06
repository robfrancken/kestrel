/**
 * Environment for launching Electron as an app in tests. Editors and tools built on Electron (VS Code, Superset…)
 * often export ELECTRON_RUN_AS_NODE=1, which would make Electron start as plain Node.
 *
 * `testBuild` sets SUITE_TEST=1, which turns on the test hooks (WP 1.8 item 5); they are off by default so the
 * smoke tests see a production-like app.
 */
export function appEnv(dataDir: string, options: { testBuild?: boolean } = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RUN_AS_NODE' && key !== 'SUITE_TEST') env[key] = value;
  }
  env['SUITE_DATA_DIR'] = dataDir;
  if (options.testBuild) env['SUITE_TEST'] = '1';
  return env;
}

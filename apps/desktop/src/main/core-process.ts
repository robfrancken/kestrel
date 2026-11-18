import type { McpLauncher } from '@suite/contracts';
import { app, utilityProcess, type UtilityProcess } from 'electron';

import { appDirsOf, coreArgs, coreForkOptions, type CoreLogLevel, type TestRegistry } from './core-args';

/**
 * Forks the core utility process (spec 01 §2.2) with its paths, log level and MCP launcher. core-supervisor.ts
 * restarts it. The app's resources and executable folders come from here: in the utility process, execPath is a
 * helper's.
 */
export function forkCoreProcess(
  modulePath: string,
  options: {
    dataDir: string;
    logLevel: CoreLogLevel;
    mainLogFile: string;
    mcpLauncher: McpLauncher | null;
    testRegistry?: TestRegistry | null;
  },
): UtilityProcess {
  return utilityProcess.fork(
    modulePath,
    coreArgs({
      ...options,
      appDirs: appDirsOf({
        platform: process.platform,
        execPath: process.execPath,
        resourcesPath: process.resourcesPath,
      }),
    }),
    coreForkOptions({ dataDir: options.dataDir, appVersion: app.getVersion(), env: process.env }),
  );
}

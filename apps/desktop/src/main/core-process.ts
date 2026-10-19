import path from 'node:path';

import { app, utilityProcess, type UtilityProcess } from 'electron';

import { coreArgs, coreForkOptions, type CoreLogLevel } from './core-args';

/**
 * Forks the core utility process (spec 01 §2.2) with its paths and log level. core-supervisor.ts restarts it. The
 * app's resources and executable folders come from here: in the utility process, execPath is a helper's.
 */
export function forkCoreProcess(
  modulePath: string,
  options: { dataDir: string; logLevel: CoreLogLevel; mainLogFile: string },
): UtilityProcess {
  return utilityProcess.fork(
    modulePath,
    coreArgs({ ...options, appDirs: [process.resourcesPath, path.dirname(process.execPath)] }),
    coreForkOptions({ dataDir: options.dataDir, appVersion: app.getVersion(), env: process.env }),
  );
}

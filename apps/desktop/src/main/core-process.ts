import { utilityProcess, type UtilityProcess } from 'electron';

import { coreArgs, type CoreLogLevel } from './core-args';

/** Forks the core utility process (spec 01 §2.2) with its paths and log level. core-supervisor.ts restarts it. */
export function forkCoreProcess(
  modulePath: string,
  options: { dataDir: string; logLevel: CoreLogLevel; mainLogFile: string },
): UtilityProcess {
  return utilityProcess.fork(modulePath, coreArgs(options), {
    serviceName: 'suite-core',
    stdio: 'inherit',
    env: { ...process.env, SUITE_DATA_DIR: options.dataDir },
  });
}

import { utilityProcess, type UtilityProcess } from 'electron';

/** Starts the core utility process (spec 01-architecture.md §2.2). Supervision and restarts arrive in WP 1.8. */
export function startCoreProcess(modulePath: string, dataDir: string): UtilityProcess {
  return utilityProcess.fork(modulePath, [], {
    serviceName: 'suite-core',
    stdio: 'inherit',
    env: { ...process.env, SUITE_DATA_DIR: dataDir },
  });
}

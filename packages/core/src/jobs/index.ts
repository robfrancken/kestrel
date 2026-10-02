import { notImplemented, type CoreServices, type JobManager } from '../services';

/**
 * Long-running transfer jobs (spec 01 §4.9). WP 0.2 stub: nothing runs, so the list is empty and starting or
 * cancelling fails with UNSUPPORTED. WP 2.5 replaces this file.
 */
export const createJobManager: (services: Omit<CoreServices, 'jobs'>) => JobManager = () => ({
  start: () => {
    throw notImplemented('Jobs', '2.5');
  },
  list: () => [],
  cancel: () => {
    throw notImplemented('Jobs', '2.5');
  },
});

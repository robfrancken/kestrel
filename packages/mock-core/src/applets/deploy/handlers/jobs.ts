import { defineMockHandlers } from '#mock-core/runtime/define';
import { cancelJob, getJob, jobLog, listJobs, watchJob } from '../jobs';

// Server change jobs (deploy Phase 2 plan §3.1): step and output events go to the window that applied the change set
// and the windows watching it; deploy.job.changed goes to every window.

export default defineMockHandlers({
  'deploy.jobs.list': (params, { mock }) => listJobs(mock, params),
  'deploy.jobs.get': ({ jobId }, { mock }) => getJob(mock, jobId),
  'deploy.jobs.watch': ({ jobId }, { mock, origin }) => watchJob(mock, jobId, origin, true),
  'deploy.jobs.unwatch': ({ jobId }, { mock, origin }) => watchJob(mock, jobId, origin, false),
  'deploy.jobs.cancel': ({ jobId }, { mock }) => cancelJob(mock, jobId),
  'deploy.jobs.log': ({ jobId, offset }, { mock }) => jobLog(mock, jobId, offset),
});

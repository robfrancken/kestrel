import { defineHandlers } from '#core/server/handlers';
import { deployService } from '../service';

// Server change jobs (deploy Phase 2 plan §3.1): detached on the Server, followed, cancelled and re-attached. A job's
// progress arrives as deploy.job.changed, deploy.job.step and deploy.job.output. Change sets start them (WP 15.11b).

const jobs = (services: Parameters<typeof deployService>[0]) => deployService(services).jobs;

export default defineHandlers({
  'deploy.jobs.list': (params, { services }) => jobs(services).list(params),
  'deploy.jobs.get': ({ jobId }, { services, origin }) => jobs(services).get(jobId, origin),
  'deploy.jobs.watch': ({ jobId }, { services, origin }) => jobs(services).watch(jobId, origin, true),
  'deploy.jobs.unwatch': ({ jobId }, { services, origin }) => jobs(services).watch(jobId, origin, false),
  'deploy.jobs.cancel': ({ jobId }, { services, origin }) => jobs(services).cancel(jobId, origin),
  'deploy.jobs.log': ({ jobId, offset }, { services, origin }) => jobs(services).log(jobId, offset, origin),
});

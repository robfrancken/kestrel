import { defineHandlers } from '../server/handlers';

// jobs.* (spec 02 §5.19). Owner: WP 2.5.
export default defineHandlers({
  'jobs.list': (_params, { services }) => services.jobs.list(),
  'jobs.cancel': ({ jobId }, { services }) => services.jobs.cancel(jobId),
});

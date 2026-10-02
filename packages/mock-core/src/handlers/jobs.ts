import { defineMockHandlers } from '../runtime/define';

export default defineMockHandlers({
  'jobs.list': (_params, { mock }) => mock.jobs.list(),
  'jobs.cancel': ({ jobId }, { mock }) => mock.jobs.cancel(jobId),
});

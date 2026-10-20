import { defineMockHandlers } from '#mock-core/runtime/define';
import { runtimeOf, siteRecord } from '../store';
import { start, stop } from '../supervise';

// Start, restart and stop (local sites design §5): each answers once spawned; readiness arrives as sites.state.

export default defineMockHandlers({
  'sites.start': ({ siteId, process }, { mock, origin, signal }) =>
    start(mock, siteId, process, origin, signal),
  'sites.restart': async ({ siteId, process }, { mock, origin, signal }) => {
    siteRecord(mock, siteId);
    stop(mock, siteId, process);
    await start(mock, siteId, process, origin, signal);
    return runtimeOf(mock, siteRecord(mock, siteId));
  },
  'sites.stop': ({ siteId, process }, { mock }) => stop(mock, siteId, process),
});

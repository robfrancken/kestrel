import { defineMockHandlers } from '#mock-core/runtime/define';
import { healthSeries } from '../series';
import { watchedOf } from '../views';

// monitor.health.* in the mock (monitor applet design §4.12): a range at the finest tier that fits, with its gaps.

export default defineMockHandlers({
  'monitor.health.series': (params, { mock }) =>
    healthSeries(watchedOf(mock, params.serverId).watched, params, mock.now().getTime()),
});

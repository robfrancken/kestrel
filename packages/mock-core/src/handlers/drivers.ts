import { driversFor } from '../fixtures/drivers';
import { pluginDrivers } from '../runtime/plugins';
import { defineMockHandlers } from '../runtime/define';

export default defineMockHandlers({
  // WP 5.2: and the drivers the plugins scenario has installed.
  'drivers.list': (_params, { mock }) =>
    structuredClone([...driversFor(mock.scenario), ...pluginDrivers(mock)]),
});

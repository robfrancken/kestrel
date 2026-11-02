import { driversFor } from '../fixtures/drivers';
import { defineMockHandlers } from '../runtime/define';

export default defineMockHandlers({
  'drivers.list': (_params, { mock }) => structuredClone([...driversFor(mock.scenario)]),
});

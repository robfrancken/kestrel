import { DRIVERS } from '../fixtures/drivers';
import { defineMockHandlers } from '../runtime/define';

export default defineMockHandlers({
  'drivers.list': () => structuredClone([...DRIVERS]),
});

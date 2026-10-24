import { defineMockHandlers } from '#mock-core/runtime/define';
import { parity } from '../parity';

// Parity with the server (local sites design §4.6 workflow 12, Phase 3 plan §3.5): names and PHP only.

export default defineMockHandlers({
  'sites.parity': (params, { mock }) => parity(mock, params),
});

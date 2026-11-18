import { defineHandlers } from '#core/server/handlers';
import { sitesService } from '../service';

// Parity with the server (local sites design §4.6 workflow 12, Phase 3 plan §3.5, SITES-21): key names and PHP only.

export default defineHandlers({
  'sites.parity': (params, { services, origin, signal }) =>
    sitesService(services).parity.compare(params, origin, signal),
});

import { defineHandlers } from '#core/server/handlers';
import { sitesService } from '../service';

// Managed runtimes (local sites Phase 3 plan §3.1, SITES-15): the pinned manifest's PHP and Node builds for this
// computer, installed on request under the data folder. The params name a kind and a version only.

export default defineHandlers({
  'sites.managed.list': (_params, { services }) => sitesService(services).managed.list(),
  'sites.managed.install': ({ kind, version }, { services }) =>
    sitesService(services).managed.install(kind, version),
  'sites.managed.cancel': ({ installId }, { services }) => sitesService(services).managed.cancel(installId),
  'sites.managed.remove': ({ kind, version }, { services }) =>
    sitesService(services).managed.remove(kind, version),
});

import { defineHandlers } from '#core/server/handlers';
import { sitesService } from '../service';

// System integration (local sites design §7.3, Phase 3 plan §3.2, SITES-16): .test names, the local CA's trust and
// ports 80/443, each previewed, approved, applied with one OS prompt and undone from its record (system/changes.ts).
// WP 13.16c implements .test names, WP 13.16d the CA's trust and the ports.

export default defineHandlers({
  'sites.system.list': (_params, { services }) => sitesService(services).system.list(),
  'sites.system.preview': ({ kind, undo }, { services }) =>
    sitesService(services).system.preview(kind, undo === true),
  'sites.system.apply': ({ kind, previewHash }, { services, origin, signal }) =>
    sitesService(services).system.apply(kind, previewHash, origin, signal),
  'sites.system.undo': ({ kind, previewHash }, { services, origin, signal }) =>
    sitesService(services).system.undo(kind, previewHash, origin, signal),
  'sites.system.check': ({ kind, previewHash }, { services, origin, signal }) =>
    sitesService(services).system.check(kind, previewHash, origin, signal),
});

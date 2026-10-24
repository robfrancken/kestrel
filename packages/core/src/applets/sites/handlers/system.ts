import { pendingHandlers } from '#core/server/handlers';

// System integration (local sites design §7.3, Phase 3 plan §3.2, SITES-16): .test names, the local CA's trust and
// ports 80/443, each previewed, approved, applied with one OS prompt and undone from its record. WP 13.16 implements
// them.

export default pendingHandlers('13.16', [
  'sites.system.list',
  'sites.system.preview',
  'sites.system.apply',
  'sites.system.undo',
  'sites.system.check',
]);

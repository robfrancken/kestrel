import { defineMockHandlers } from '#mock-core/runtime/define';
import { applyChange, checkChange, listChanges, previewChange, undoChange } from '../system';

// System integration (local sites design §7.3, Phase 3 plan §3.2): preview, apply and undo bound to the preview.

export default defineMockHandlers({
  'sites.system.list': (_params, { mock }) => listChanges(mock),
  'sites.system.preview': ({ kind, undo }, { mock }) => previewChange(mock, kind, undo === true),
  'sites.system.apply': ({ kind, previewHash }, { mock, origin, signal }) =>
    applyChange(mock, kind, previewHash, origin, signal),
  'sites.system.undo': ({ kind, previewHash }, { mock, origin, signal }) =>
    undoChange(mock, kind, previewHash, origin, signal),
  'sites.system.check': ({ kind, previewHash }, { mock }) => checkChange(mock, kind, previewHash),
});

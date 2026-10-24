import { defineMockHandlers } from '#mock-core/runtime/define';
import { cancelManaged, installManaged, listManaged, removeManaged } from '../managed';

// Managed runtimes (local sites Phase 3 plan §3.1): the pinned manifest's builds, installed on request.

export default defineMockHandlers({
  'sites.managed.list': (_params, { mock }) => listManaged(mock),
  'sites.managed.install': ({ kind, version }, { mock }) => installManaged(mock, kind, version),
  'sites.managed.cancel': ({ installId }, { mock }) => {
    cancelManaged(mock, installId);
    return null;
  },
  'sites.managed.remove': ({ kind, version }, { mock }) => {
    removeManaged(mock, kind, version);
    return null;
  },
});

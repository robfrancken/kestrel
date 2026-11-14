import { defineMockHandlers } from '#mock-core/runtime/define';
import { createEntity, dropEntity, listEntities } from '../entities';
import { listNative, nativeLogs, removeNative, startNative, stopNative } from '../native';

// Native services (local sites design §8, Phase 3 plan §3.3): one loopback instance per kind and line, and an S3
// service's buckets (B8, 2.76.0).

export default defineMockHandlers({
  'sites.native.list': (_params, { mock }) => listNative(mock),
  'sites.native.start': ({ id }, { mock, origin, signal }) => startNative(mock, id, origin, signal),
  'sites.native.stop': ({ id }, { mock }) => stopNative(mock, id),
  'sites.native.logs': ({ id, tail }, { mock }) => nativeLogs(mock, id, tail),
  'sites.native.remove': async (params, { mock, origin, signal }) => {
    await removeNative(mock, params, origin, signal);
    return null;
  },
  'sites.native.entities.list': ({ id }, { mock }) => listEntities(mock, id),
  'sites.native.entities.create': (params, { mock, origin, signal }) =>
    createEntity(mock, params, origin, signal),
  'sites.native.entities.empty': async (params, { mock, origin, signal }) => {
    await dropEntity(mock, params, false, origin, signal);
    return null;
  },
  'sites.native.entities.remove': async (params, { mock, origin, signal }) => {
    await dropEntity(mock, params, true, origin, signal);
    return null;
  },
});

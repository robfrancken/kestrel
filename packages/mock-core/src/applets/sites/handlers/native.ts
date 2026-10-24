import { defineMockHandlers } from '#mock-core/runtime/define';
import { listNative, nativeLogs, removeNative, startNative, stopNative } from '../native';

// Native services (local sites design §8, Phase 3 plan §3.3): one loopback instance per kind and line.

export default defineMockHandlers({
  'sites.native.list': (_params, { mock }) => listNative(mock),
  'sites.native.start': ({ id }, { mock, origin, signal }) => startNative(mock, id, origin, signal),
  'sites.native.stop': ({ id }, { mock }) => stopNative(mock, id),
  'sites.native.logs': ({ id, tail }, { mock }) => nativeLogs(mock, id, tail),
  'sites.native.remove': async (params, { mock, origin, signal }) => {
    await removeNative(mock, params, origin, signal);
    return null;
  },
});

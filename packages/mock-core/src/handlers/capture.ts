import {
  captureMode,
  capturedRequest,
  clearCaptured,
  exportCaptured,
  listCaptured,
  setCaptureMode,
} from '../runtime/capture';
import { defineMockHandlers } from '../runtime/define';

// capture.* (capture and snapshot design §8.2): a site's recorded requests, its mode, an export and a clear.

export default defineMockHandlers({
  'capture.requests.list': (params, { mock }) => listCaptured(mock, params),
  'capture.requests.get': ({ requestId }, { mock }) => capturedRequest(mock, requestId),
  'capture.requests.clear': ({ siteId }, { mock }) => clearCaptured(mock, siteId),
  'capture.mode.get': ({ siteId }, { mock }) => captureMode(mock, siteId),
  'capture.mode.set': ({ siteId, mode }, { mock }) => setCaptureMode(mock, siteId, mode),
  'capture.export': ({ requestIds, path }, { mock }) => exportCaptured(mock, requestIds, path),
});

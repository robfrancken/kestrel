import { captureService } from '#core/capture/service';
import { defineHandlers } from '#core/server/handlers';

// capture.* (capture and snapshot design §8.2, 2.34.0): a site's recorded requests, redacted before they are stored
// (capture/service.ts). A request id is local: one from another machine, or an expired one, is NOT_FOUND.

export default defineHandlers({
  'capture.requests.list': (params, { services }) => captureService(services).list(params),
  'capture.requests.get': ({ requestId }, { services }) => captureService(services).get(requestId),
  'capture.requests.clear': ({ siteId }, { services }) => captureService(services).clear(siteId),
  'capture.mode.get': ({ siteId }, { services }) => captureService(services).mode(siteId),
  'capture.mode.set': (params, { services }) => captureService(services).setMode(params),
  'capture.export': (params, { services }) => captureService(services).exportRequests(params),
});

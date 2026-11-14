import { defineMockHandlers } from '#mock-core/runtime/define';
import { applyImage, cancelImage, planImage } from '../images';

// Image sites (2.73.0; review Phase 3 plan §3.5): the seam `review` builds its Run image against.

export default defineMockHandlers({
  'sites.images.plan': (request, { mock }) => planImage(mock, request),
  'sites.images.apply': (params, { mock, origin, signal }) => applyImage(mock, params, origin, signal),
  'sites.images.cancel': ({ runId }, { mock, origin }) => cancelImage(mock, runId, origin),
});

import { defineMockHandlers } from '#mock-core/runtime/define';
import { imageForSession } from '../images';

// Review Phase 3 plan §3.5 (2.74.0): a pull request's image, in the mock.

export default defineMockHandlers({
  'review.images.forSession': ({ sessionId }, { mock }) => imageForSession(mock, sessionId),
});

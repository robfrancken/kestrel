import { defineMockHandlers } from '#mock-core/runtime/define';
import {
  allowHost,
  captureStep,
  closeBrowser,
  forgetHost,
  getCapture,
  listBrowsers,
  listCaptures,
  navigateBrowser,
  openBrowser,
  overlay,
  rememberedHosts,
  removeCapture,
} from '../browser';

// The review window and its captures (review Phase 3 plan §3.1) in the mock: its state, without a window.

export default defineMockHandlers({
  'review.browser.open': ({ sessionId }, ctx) => openBrowser(ctx.mock, sessionId, ctx),
  'review.browser.navigate': (params, ctx) => navigateBrowser(ctx.mock, params, ctx),
  'review.browser.allow': (params, ctx) => allowHost(ctx.mock, params, ctx),
  'review.browser.hosts': ({ repository }, { mock }) => rememberedHosts(mock, repository),
  'review.browser.forget': ({ repository, host, port }, { mock }) =>
    forgetHost(mock, repository, { host, port }),
  'review.browser.capture': (params, ctx) => captureStep(ctx.mock, params, ctx),
  'review.browser.overlay': (params, ctx) => overlay(ctx.mock, params, ctx),
  'review.browser.close': ({ browserId }, ctx) => closeBrowser(ctx.mock, browserId, ctx),
  'review.browser.list': (_params, { mock, origin }) => listBrowsers(mock, origin),
  'review.captures.list': ({ sessionId }, { mock }) => listCaptures(mock, sessionId),
  'review.captures.get': ({ captureId }, { mock }) => getCapture(mock, captureId),
  'review.captures.remove': ({ captureId }, { mock }) => removeCapture(mock, captureId),
});

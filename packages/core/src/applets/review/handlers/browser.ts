import { defineHandlers } from '#core/server/handlers';
import { reviewBrowsers } from '../browser';

// The review window (review Phase 3 plan §3.1, WP 14.15, REVIEW-18): open, navigate, capture, the allowed hosts and
// the design overlay. Only the app window that opened a review window drives it (NOT_FOUND otherwise).

export default defineHandlers({
  'review.browser.open': ({ sessionId }, { services, origin }) =>
    reviewBrowsers(services).open(sessionId, origin),
  'review.browser.navigate': (params, { services, origin }) =>
    reviewBrowsers(services).navigate(params, origin),
  'review.browser.capture': (params, { services, origin }) =>
    reviewBrowsers(services).capture(params, origin),
  'review.browser.close': ({ browserId }, { services, origin }) =>
    reviewBrowsers(services).close(browserId, origin),
  'review.browser.list': (_params, { services, origin }) => reviewBrowsers(services).list(origin),
  'review.browser.allow': (params, { services, origin }) => reviewBrowsers(services).allow(params, origin),
  'review.browser.forget': ({ repository, host, port }, { services }) =>
    reviewBrowsers(services).forget(repository, { host, port }),
  'review.browser.hosts': ({ repository }, { services }) => reviewBrowsers(services).hosts(repository),
  'review.browser.overlay': (params, { services, origin }) =>
    reviewBrowsers(services).overlay(params, origin),
});

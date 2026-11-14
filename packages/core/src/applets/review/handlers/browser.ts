import { suiteError } from '@suite/contracts';

import { defineHandlers, pendingHandlers } from '#core/server/handlers';
import { reviewBrowsers } from '../browser';

// The review window (review Phase 3 plan §3.1, WP 14.15, REVIEW-18): open, navigate, capture, the allowed hosts and
// the design overlay. Only the app window that opened a review window drives it (NOT_FOUND otherwise). Personas and
// base vs branch side by side (§3.6, 2.65.0) are WP 14.16's: until then open refuses them UNSUPPORTED, so a window
// never claims a persona it didn't sign in as.

export default defineHandlers({
  'review.browser.open': ({ sessionId, persona, baseSiteId }, { services, origin }) =>
    persona !== undefined || baseSiteId !== undefined
      ? Promise.reject(
          suiteError('UNSUPPORTED', 'Personas and side by side are not implemented yet (WP 14.16)'),
        )
      : reviewBrowsers(services).open(sessionId, origin),
  ...pendingHandlers('14.16', ['review.browser.personas', 'review.browser.sync']),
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

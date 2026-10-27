import { pendingHandlers } from '#core/server/handlers';

// The review window (review Phase 3 plan §3.1, WP 14.15, REVIEW-18): open, navigate, capture, the allowed hosts and
// the design overlay. Review Phase 3's PR 8 implements it, with main's window from PR 7.

export default pendingHandlers('14.15', [
  'review.browser.open',
  'review.browser.navigate',
  'review.browser.capture',
  'review.browser.close',
  'review.browser.list',
  'review.browser.allow',
  'review.browser.forget',
  'review.browser.hosts',
  'review.browser.overlay',
]);

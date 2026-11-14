import { pendingHandlers } from '#core/server/handlers';

// Review Phase 3 plan §3.2.4 (2.71.0): steps suggested by AI from the pull request, through the AI provider layer.
// WP 5.16 builds it; until then it rejects UNSUPPORTED, and nothing is sent.
export default pendingHandlers('5.16', ['review.steps.suggest']);

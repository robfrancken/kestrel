import { pendingHandlers } from '#core/server/handlers';

// Findings with server-side evidence (capture and snapshot design §8.3, §14, §16.3; WP 14.14a, 2.35.0): filed from a
// step, kept with their own copy of its evidence, and posted as a comment or an issue after a preview. 14.14a's core
// PR implements them, after the 13.19b follow-ups; until then they answer UNSUPPORTED, and the mock answers.

export default pendingHandlers('14.14', [
  'review.findings.create',
  'review.findings.list',
  'review.findings.get',
  'review.findings.remove',
  'review.findings.preview',
  'review.findings.post',
  'review.findings.tracking',
  'review.findings.track',
  'review.findings.stepStarted',
]);

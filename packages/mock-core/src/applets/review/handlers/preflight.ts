import { requireAccount } from '#mock-core/runtime/accounts';
import { defineMockHandlers } from '#mock-core/runtime/define';
import { preflight } from '../preflight';

// Warnings before testing (review Phase 2 plan §3.5), from the fixtures' branch rules.

export default defineMockHandlers({
  'review.preflight': ({ repository, number, check }, { mock }) =>
    preflight(mock, repository, number, requireAccount(mock, repository.host), check),
});

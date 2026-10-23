import type { CoreClient } from '@suite/rpc';
import type { RepoRef } from '@suite/contracts';

import { setup } from '../helpers';

// The `review` scenario for the Phase 2 mock tests (review Phase 2 plan §6.7), at a fixed time.

export const shop: RepoRef = { host: 'github.com', owner: 'acme', name: 'shop' };
export const docs: RepoRef = { ...shop, name: 'docs' };
/** A commit id from a short hex prefix, as the fixtures write them. */
export const sha = (prefix: string): string => prefix.padEnd(40, '0');

export function reviewScenario(): { core: CoreClient; close: () => void } {
  const { core, close } = setup({ scenario: 'review', now: () => new Date('2026-10-24T10:00:00.000Z') });
  return { core, close };
}

/** The seeded session of a pull request. */
export async function sessionOf(core: CoreClient, number: number) {
  const found = (await core.review.sessions.list({})).find((s) => s.number === number);
  if (!found) throw new Error(`No session on #${number}`);
  return core.review.sessions.get({ sessionId: found.id });
}

import { captureApi } from '#core/capture/api';
import type { CoreServices } from '#core/services';
import { snapshotsApi } from '#core/snapshots/api';
import { reviewDeps, reviewService } from '../service';
import { createFindings, type Findings } from './service';

// WP 14.14a: one findings service per core, beside the review service and on its accounts and code host clients;
// capture's records and the snapshots come through their core-internal APIs (capture/api.ts, snapshots/api.ts).

const services = new WeakMap<CoreServices, Findings>();

export function reviewFindings(core: CoreServices): Findings {
  const existing = services.get(core);
  if (existing) return existing;
  const review = reviewService(core);
  const deps = reviewDeps(core);
  const created = createFindings({
    store: core.store,
    session: (sessionId) => review.sessions.live(sessionId),
    accounts: deps.accounts,
    hosting: deps.hosting,
    capture: captureApi(core),
    snapshots: snapshotsApi(core),
    jobs: core.jobs,
    emit: (change) => core.events.broadcast('review.findings.changed', change),
    logger: core.logger,
    now: deps.now,
    newId: deps.newId,
  });
  services.set(core, created);
  return created;
}

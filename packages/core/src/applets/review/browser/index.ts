import { suiteError } from '@suite/contracts';
import { v7 as uuidv7 } from 'uuid';

import { egressOf } from '#core/runtime/internals';
import { onLifecycle } from '#core/runtime/lifecycle';
import { personaLogin, servingSiteUrl, sitePersonas } from '#core/runtimes';
import type { CoreServices } from '#core/services';
import { reviewService } from '../service';
import { reviewProxy } from './proxy';
import { createBrowsers, type Browsers } from './service';

// Review Phase 3 plan §3.1 (PR 8): one set of review windows per core, made on first use. Main's events about a window
// reach it through main.reviewWindow.changed; a window that goes away closes the review windows it opened, and the
// core closing closes them all.

const services = new WeakMap<CoreServices, Browsers>();

export function reviewBrowsers(core: CoreServices): Browsers {
  const existing = services.get(core);
  if (existing) return existing;
  const gate = egressOf(core);
  if (gate === null) throw suiteError('INTERNAL', 'The core has no egress gate');
  const review = reviewService(core);
  const browsers = createBrowsers({
    store: core.store,
    session: (sessionId) => review.sessions.live(sessionId),
    evidence: review.evidence,
    main: core.main.main.reviewWindow,
    // Main forks the core with its environment, so a development run names the dev server here as it does to main.
    startProxy: reviewProxy(gate, process.env),
    siteUrl: servingSiteUrl,
    personas: sitePersonas,
    login: personaLogin,
    testedAs: review.testedAs,
    gate,
    emit: (origin, change) => core.events.toOrigin(origin, 'review.browser.changed', change),
    newId: () => uuidv7(),
    now: () => new Date(),
  });
  services.set(core, browsers);
  const unsubscribe = core.main.on('main.reviewWindow.changed', (change) => browsers.changed(change));
  // A window closes once its session is started over or its target changes, so it never shows a stale one.
  const unsubscribeSessions = review.sessions.onChanged((sessionId) => browsers.sessionChanged(sessionId));
  onLifecycle(core, {
    releaseOrigin: (origin) => browsers.releaseOrigin(origin),
    close: () => {
      unsubscribe();
      unsubscribeSessions();
      void browsers.closeAll().catch(() => undefined);
    },
  });
  return browsers;
}

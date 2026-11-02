import { withBrand } from '@suite/brand';
import { suiteError, type SuiteErrorException } from '@suite/contracts';

import { askOnce, REVIEW_LIMIT, type Refusal } from '#core/programs/ask-once';
import type { MainClient } from '#core/services';
import type { AppStore } from '#core/store/types';
import { trustPromptPieces, type TrustPromptPlugin } from './registry/trust-text';

// The trust prompt (WP 5.2 plan §3.6): main's own box, through askOnce. Its hash is the driver, its publisher and what
// it claims (claims.ts trustHash), so it asks before the first install of each driver and again when any of them
// changes, never twice once approved. A decline holds until the core restarts (`declinedBefore`). What askOnce counts
// against its limits is the box's own text (registry/trust-text.ts, review of #509). Without main nothing is approved.

function refused(reason: Refusal): SuiteErrorException {
  const data = { phase: 'trust' };
  switch (reason) {
    case 'CANCELLED':
      return suiteError('CANCELLED', 'The install was cancelled', { data });
    case 'PROMPT_CANCELLED':
      return suiteError('PROMPT_CANCELLED', 'The driver wasn’t trusted, so nothing was installed', { data });
    case 'declinedBefore':
      return suiteError('PROMPT_CANCELLED', 'You declined this driver earlier, so nothing was installed', {
        hint: withBrand('Restart {brand} to be asked again.'),
        data: { ...data, reason },
      });
    case 'UNSUPPORTED':
      return suiteError('UNSUPPORTED', 'Installing a driver needs the trust prompt', { data });
    case 'tooLongToConfirm':
      return suiteError(
        'INVALID_INPUT',
        `This driver’s trust prompt is too long to review (${REVIEW_LIMIT})`,
        {
          data: { ...data, reason },
        },
      );
  }
}

export async function askTrust(
  deps: { store: Pick<AppStore, 'programApprovals'>; main: MainClient; platform?: NodeJS.Platform },
  request: { hash: string; plugin: TrustPromptPlugin; windowId: string | null; signal?: AbortSignal },
): Promise<void> {
  await askOnce(
    {
      hash: request.hash,
      shown: trustPromptPieces(request.plugin, deps.platform ?? process.platform),
      signal: request.signal,
      ask: (signal) =>
        deps.main.main.confirmPlugin({ windowId: request.windowId, plugin: request.plugin }, { signal }),
      refused,
    },
    deps.store,
  );
}

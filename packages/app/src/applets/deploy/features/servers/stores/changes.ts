import type { ServerChangeRequest, ServerChangeSet } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import { attempt, servers } from '../composables/context';
import { useJobsStore } from './jobs';
import { useServerPageStore } from './page';

// Review changes (deploy Phase 2 plan §3.1): every edit on the Server page ends here. deploy.changes.plan reads the
// Server and answers the change set; the sheet shows it exactly; Apply sends its hash, the change set's rung asks
// (the shared ladder dialog), and the job opens in Activity. The change set lives only while the sheet shows it:
// closing the sheet discards it on the core, so a request's values (a TLS email, say) aren't kept.

export const useChangesStore = defineStore('deploy.server.changes', () => {
  const changeSet = shallowRef<ServerChangeSet | null>(null);
  /** The core no longer holds the change set the user saw, or it changed: Review again takes Apply's place. */
  const stale = shallowRef(false);
  const busy = shallowRef(false);
  let asked: { serverId: string; request: ServerChangeRequest } | null = null;

  /** Plans the request and shows its change set; false when the core refused it (a toast says why). */
  async function review(serverId: string, request: ServerChangeRequest): Promise<boolean> {
    if (busy.value) return false;
    busy.value = true;
    const planned = await attempt('deploy.changes.error.plan', () =>
      servers().core.deploy.changes.plan({ serverId, request }),
    );
    busy.value = false;
    if (!planned) return false;
    drop(changeSet.value);
    asked = { serverId, request };
    changeSet.value = planned;
    stale.value = false;
    return true;
  }

  /** Reviews the request on the Server on screen. */
  async function reviewHere(request: ServerChangeRequest): Promise<boolean> {
    const serverId = useServerPageStore().serverId;
    return serverId === null ? false : review(serverId, request);
  }

  async function again(): Promise<void> {
    if (asked !== null) await review(asked.serverId, asked.request);
  }

  async function apply(): Promise<void> {
    const shown = changeSet.value;
    if (!shown || busy.value || stale.value) return;
    busy.value = true;
    const started = await attempt(
      'deploy.changes.error.apply',
      () => servers().core.deploy.changes.apply({ changeSetId: shown.changeSetId, hash: shown.hash }),
      (error) => {
        if (error.code !== 'PREVIEW_REQUIRED') return false;
        stale.value = true;
        return true;
      },
    );
    busy.value = false;
    if (!started) return;
    changeSet.value = null;
    asked = null;
    useServerPageStore().tab = 'activity';
    await useJobsStore().open(started.jobId);
  }

  const drop = (old: ServerChangeSet | null): void => {
    if (old)
      void servers()
        .core.deploy.changes.discard({ changeSetId: old.changeSetId })
        .catch(() => undefined);
  };

  /** Drops the change set on the core too: it applies once, or never. */
  function discard(): void {
    drop(changeSet.value);
    changeSet.value = null;
    asked = null;
    stale.value = false;
  }

  return { changeSet, stale, busy, review, reviewHere, again, apply, discard };
});

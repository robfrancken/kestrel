import type { ServerChangeRequest, ServerChangeSet } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import { attempt, servers } from '../composables/context';
import { bodyOf, handEditDiff, managedHash, recordedBody } from '../composables/view';
import { useJobsStore } from './jobs';
import { useServerPageStore } from './page';

// Review changes (deploy Phase 2 plan §3.1): every edit on the Server page ends here. deploy.changes.plan reads the
// Server and answers the change set; the sheet shows it exactly; Apply sends its hash, the change set's rung asks
// (the shared ladder dialog), and the job opens in Activity. The change set lives only while the sheet shows it:
// closing the sheet discards it on the core, so a request's values (a TLS email, say) aren't kept. Keep live also shows
// the hand edit it keeps: the diff from the text the Server's last job wrote there (its header names that text's hash),
// found in the Server's job history (the #284 review's PR 15 follow-up).

/** How many of the Server's latest succeeded jobs Keep live reads for the text a file had. */
const HISTORY_JOBS = 20;

/** Keep live's hand edit: `unknown` when no job in the Server's history wrote the text its header names. */
export type HandEdit = { state: 'loading' } | { state: 'found'; diff: string } | { state: 'unknown' };

export const useChangesStore = defineStore('deploy.server.changes', () => {
  const changeSet = shallowRef<ServerChangeSet | null>(null);
  /** The core no longer holds the change set the user saw, or it changed: Review again takes Apply's place. */
  const stale = shallowRef(false);
  const busy = shallowRef(false);
  const handEdit = shallowRef<HandEdit | null>(null);
  /** Counts loads, so a change set reviewed again drops an earlier one's answer. */
  let loads = 0;
  const clearHandEdit = (): void => {
    loads += 1;
    handEdit.value = null;
  };
  let asked: { serverId: string; request: ServerChangeRequest } | null = null;

  /** Plans the request and shows its change set; false when the core refused it (a toast says why). */
  async function review(serverId: string, request: ServerChangeRequest): Promise<boolean> {
    if (busy.value) return false;
    busy.value = true;
    const planned = await attempt(
      'deploy.changes.error.plan',
      () => servers().core.deploy.changes.plan({ serverId, request }),
      undefined,
      request.area,
    );
    busy.value = false;
    if (!planned) return false;
    drop(changeSet.value);
    asked = { serverId, request };
    changeSet.value = planned;
    stale.value = false;
    clearHandEdit();
    if (request.area === 'keepLive') void loadHandEdit(serverId, planned, loads);
    return true;
  }

  /** The text the file's header names, from the Server's jobs, newest first: the body the last of them wrote. */
  async function recordedText(serverId: string, path: string, hash: string): Promise<string | null> {
    const { core } = servers();
    const { jobs } = await core.deploy.jobs.list({ serverId, limit: 50 });
    for (const summary of jobs.filter((job) => job.state === 'succeeded').slice(0, HISTORY_JOBS)) {
      const body = recordedBody(await core.deploy.jobs.get({ jobId: summary.jobId }), path, hash);
      if (body !== null) return body;
    }
    return null;
  }

  async function loadHandEdit(serverId: string, shown: ServerChangeSet, load: number): Promise<void> {
    const file = shown.operations.find((op) => op.kind === 'file');
    const hash = file ? managedHash(file.before) : null;
    if (!file || file.before === null || hash === null) {
      handEdit.value = { state: 'unknown' };
      return;
    }
    handEdit.value = { state: 'loading' };
    const recorded = await recordedText(serverId, file.path, hash).catch(() => null);
    if (load !== loads) return;
    handEdit.value =
      recorded === null
        ? { state: 'unknown' }
        : { state: 'found', diff: handEditDiff(recorded, bodyOf(file.before)) };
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
    clearHandEdit();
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
    clearHandEdit();
    asked = null;
    stale.value = false;
  }

  return { changeSet, stale, busy, handEdit, review, reviewHere, again, apply, discard };
});

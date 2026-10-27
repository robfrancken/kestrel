import { toSuiteError, type ServerAudit, type ServerAuditFinding, type SuiteError } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import { fixPatch } from '../composables/audit';
import { servers } from '../composables/context';
import { useServerPageStore } from './page';
import { useProvisionStore } from './provision';
import { useProvisionRunsStore } from './runs';

// The Audit tab (deploy Phase 4 plan §3.3, Q6; DEPLOY-40): the Server's last audit (deploy.audit.last) when the tab
// first shows, and the read-only audit itself (deploy.audit.run) only on Run audit. Fix opens the Provision tab with
// the finding's fields set in its form (a run on screen there closes); the user plans and provisions from there, so
// nothing here changes the Server.

export const useAuditStore = defineStore('deploy.server.audit', () => {
  const serverId = shallowRef<string | null>(null);
  const audit = shallowRef<ServerAudit | null>(null);
  const loading = shallowRef(false);
  const running = shallowRef(false);
  /** Why the last read or run failed; the tab shows it with Run audit. */
  const error = shallowRef<SuiteError | null>(null);

  const shows = (id: string): boolean => serverId.value === id;

  async function read(id: string, call: () => Promise<ServerAudit | null>): Promise<void> {
    error.value = null;
    try {
      const found = await call();
      if (shows(id)) audit.value = found;
    } catch (caught) {
      if (shows(id)) error.value = toSuiteError(caught);
    }
  }

  /** Reads the last audit once per visit: it survives switching sub-tabs. */
  async function show(id: string): Promise<void> {
    if (shows(id)) return;
    hide();
    serverId.value = id;
    loading.value = true;
    await read(id, () => servers().core.deploy.audit.last({ serverId: id }));
    if (shows(id)) loading.value = false;
  }

  async function run(): Promise<void> {
    const id = serverId.value;
    if (id === null || running.value) return;
    running.value = true;
    await read(id, () => servers().core.deploy.audit.run({ serverId: id }));
    if (shows(id)) running.value = false;
  }

  function fix(finding: ServerAuditFinding): void {
    const id = serverId.value;
    if (id === null || finding.fix === null) return;
    const page = useServerPageStore();
    useProvisionRunsStore().close();
    useProvisionStore().fix(id, { finding, patch: fixPatch(finding.id, page.server?.user === 'root') });
    page.tab = 'provision';
  }

  function hide(): void {
    serverId.value = null;
    [audit.value, error.value, loading.value, running.value] = [null, null, false, false];
  }

  return { serverId, audit, loading, running, error, show, run, fix, hide };
});

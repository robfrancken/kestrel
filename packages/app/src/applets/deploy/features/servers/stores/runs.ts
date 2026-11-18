import type { ProvisionRun, ProvisionRunSummary } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { attempt, servers } from '../composables/context';
import { deployServerDraft, isFinalRun } from '../composables/run';
import { useServerPageStore } from './page';

// The Server's provisioning runs (deploy Phase 3 plan §3.3, §3.6, §3.8): its runs from this machine, newest first, kept
// current by deploy.provision.changed; and the run on screen. Opening a run only reads it (deploy.provision.get, which
// follows its current job again and never starts the next one), so neither a link nor the history ever continues
// one: a `detached` run waits for Continue, which is deploy.provision.resume. Each change re-reads the run on screen
// for its modules' states, and only the newest read counts. After a run that finished, the deploy user's Server record
// is saved from the provisioning login's, with nothing secret.

const PAGE = 20;

export const useProvisionRunsStore = defineStore('deploy.server.provisionRuns', () => {
  const serverId = shallowRef<string | null>(null);
  const runs = shallowRef<ProvisionRunSummary[]>([]);
  const nextCursor = shallowRef<string | null>(null);
  const loading = shallowRef(false);
  const run = shallowRef<ProvisionRun | null>(null);
  const busy = shallowRef(false);
  /** Polite, for module changes only. */
  const announcement = shallowRef('');
  let shownId: string | null = null;
  let reads = 0;

  async function fetchPage(id: string, cursor?: string): Promise<void> {
    loading.value = true;
    const page = await attempt('deploy.provision.error.list', () =>
      servers().core.deploy.provision.list({ serverId: id, limit: PAGE, ...(cursor ? { cursor } : {}) }),
    );
    if (serverId.value !== id) return;
    loading.value = false;
    if (!page) return;
    const known = new Set(runs.value.map((r) => r.provisionId));
    runs.value = [...runs.value, ...page.runs.filter((r) => !known.has(r.provisionId))];
    nextCursor.value = page.nextCursor;
  }

  /** The Server's first page of runs. */
  async function load(id: string): Promise<void> {
    serverId.value = id;
    runs.value = [];
    nextCursor.value = null;
    await fetchPage(id);
  }

  async function more(): Promise<void> {
    if (serverId.value !== null && nextCursor.value !== null && !loading.value)
      await fetchPage(serverId.value, nextCursor.value);
  }

  function announce(before: ProvisionRun | null, after: ProvisionRun): void {
    const { i18n } = servers();
    const changed = after.modules.filter(
      (m) => before?.modules.find((old) => old.id === m.id)?.state !== m.state,
    );
    const last = before === null ? undefined : changed.at(-1);
    if (last)
      announcement.value = i18n.t('deploy.provision.announce', {
        module: i18n.t(`deploy.provision.module.${last.id}`),
        state: i18n.t(`deploy.provision.runModuleState.${last.state}`),
      });
  }

  function take(read: ProvisionRun): void {
    if (shownId !== read.provisionId) return;
    announce(run.value, read);
    run.value = read;
  }

  /** Reads the run on screen again; an older read that lands later is dropped. */
  async function read(id: string, quiet = false): Promise<void> {
    const n = (reads += 1);
    const call = () => servers().core.deploy.provision.get({ provisionId: id });
    const found = quiet
      ? await call().catch(() => undefined)
      : await attempt('deploy.provision.error.load', call);
    if (found && n === reads) take(found);
  }

  /** Shows a run: read only, whatever its state. */
  async function open(id: string): Promise<void> {
    if (shownId === id && run.value !== null) return;
    close();
    shownId = id;
    await read(id);
  }

  function close(): void {
    shownId = null;
    run.value = null;
    announcement.value = '';
  }

  async function act(call: (provisionId: string) => Promise<unknown>): Promise<void> {
    const shown = run.value;
    if (!shown || busy.value) return;
    busy.value = true;
    await call(shown.provisionId);
    busy.value = false;
  }

  /** Continue, for a run this machine lost: plans each module still to run again; it never approves anything. */
  const resume = (): Promise<void> =>
    act(async (provisionId) => {
      const resumed = await attempt('deploy.provision.error.resume', () =>
        servers().core.deploy.provision.resume({ provisionId }),
      );
      if (!resumed) return;
      // Newer than any read still on its way.
      reads += 1;
      take(resumed);
    });

  /**
   * Asks before Stop, naming the current module and the finished ones, which stay on the Server. Only the current
   * module's started change set is cancelled and put back: the change sets it applied before stay (#533's review).
   */
  function confirmStop(shown: ProvisionRun): Promise<boolean> {
    const { dialogs, i18n } = servers();
    const name = (id: ProvisionRun['modules'][number]['id']): string =>
      i18n.t(`deploy.provision.module.${id}`);
    const done = shown.modules
      .filter((module) => module.state === 'succeeded')
      .map((module) => name(module.id));
    const params = {
      server: shown.serverName,
      module:
        shown.currentModule === null
          ? i18n.t('deploy.provision.run.stop.current')
          : name(shown.currentModule),
      done: done.join(', '),
    };
    return dialogs.confirm({
      title: i18n.t('deploy.provision.run.stop.title', params),
      message: i18n.t(
        done.length > 0 ? 'deploy.provision.run.stop.kept' : 'deploy.provision.run.stop.none',
        params,
      ),
      confirmLabel: i18n.t('deploy.provision.run.cancel'),
      destructive: true,
    });
  }

  /**
   * Stop, once confirmed: the current module's job is cancelled (its files restored past `files`); the modules before
   * it stay. A run that finished while the confirm was open has nothing left to stop.
   */
  const cancel = (): Promise<void> =>
    act(async (provisionId) => {
      const shown = run.value;
      if (!shown || !(await confirmStop(shown))) return;
      const now = run.value;
      if (now?.provisionId !== provisionId || isFinalRun(now.state)) return;
      await attempt('deploy.provision.error.cancel', () =>
        servers().core.deploy.provision.cancel({ provisionId }),
      );
    });

  /** The deploy user's Server record, from the provisioning login's; the page then finds it on the same machine. */
  const saveDeployServer = (): Promise<void> =>
    act(async () => {
      const page = useServerPageStore();
      const [server, shown] = [page.server, run.value];
      if (!server || !shown) return;
      const draft = deployServerDraft(server, shown.profile.deployUser);
      const saved = await attempt('deploy.provision.error.save', () =>
        servers().core.servers.create({ draft }),
      );
      if (saved) await page.refreshPeers();
    });

  function onChanged(summary: ProvisionRunSummary): void {
    if (summary.serverId === serverId.value) {
      const listed = runs.value.some((r) => r.provisionId === summary.provisionId);
      runs.value = listed
        ? runs.value.map((r) => (r.provisionId === summary.provisionId ? summary : r))
        : [summary, ...runs.value];
    }
    const shown = run.value;
    if (shown?.provisionId !== summary.provisionId) return;
    run.value = { ...shown, ...summary };
    void read(summary.provisionId, true);
  }

  function reset(): void {
    close();
    serverId.value = null;
    runs.value = [];
    nextCursor.value = null;
    loading.value = false;
    busy.value = false;
  }

  function listen(ctx: FeatureContext): () => void {
    const off = ctx.core.on('deploy.provision.changed', ({ run: summary }) => onChanged(summary));
    return () => {
      off();
      reset();
    };
  }

  return {
    serverId,
    runs,
    nextCursor,
    loading,
    run,
    busy,
    announcement,
    load,
    more,
    open,
    close,
    resume,
    cancel,
    saveDeployServer,
    reset,
    listen,
  };
});

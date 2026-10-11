import type { JobInfo } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

// The jobs this window knows about (spec 02 §2.11): started from a dialog, or listed by the core.

export const useJobsStore = defineStore('transfer.jobs', () => {
  const jobs = shallowRef<JobInfo[]>([]);

  function upsert(info: JobInfo): void {
    const index = jobs.value.findIndex((j) => j.jobId === info.jobId);
    jobs.value =
      index === -1 ? [...jobs.value, info] : jobs.value.map((j, i) => (i === index ? { ...j, ...info } : j));
  }

  /** Reloads the list from the core, keeping jobs it no longer reports. */
  async function refresh(core: CoreClient): Promise<void> {
    for (const info of await core.jobs.list()) upsert(info);
  }

  /** A dialog started a job: show it at once. */
  async function started(core: CoreClient): Promise<void> {
    await refresh(core);
  }

  return { jobs, upsert, refresh, started };
});

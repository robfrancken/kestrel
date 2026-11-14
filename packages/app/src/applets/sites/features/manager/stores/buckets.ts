import type { NativeEntity } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import { whileBusy } from '../composables/busy';
import { manager, tryCore } from '../composables/context';

// An S3 instance's buckets (B8, 2.76.0; WP 13.25), read through the core while it runs: the list per instance, the
// bucket being emptied or removed (its dialog wants the name typed), and what is in flight. The core asks its rungs:
// `execute` to create one, `destructive` to empty or remove one.

/** A bucket the Empty or Remove dialog asks about. */
export interface BucketDrop {
  id: string;
  name: string;
  remove: boolean;
}

export const useBucketsStore = defineStore('sites.manager.buckets', () => {
  /** Each instance's buckets, once listed. */
  const lists = shallowRef<ReadonlyMap<string, NativeEntity[]>>(new Map());
  /** The instances with a create, empty or remove in flight. */
  const busy = shallowRef<ReadonlySet<string>>(new Set());
  const dropping = shallowRef<BucketDrop | null>(null);

  const core = () => manager().core.sites.native.entities;

  async function load(id: string): Promise<void> {
    const found = await tryCore('sites.native.buckets.error.list', () => core().list({ id }));
    if (found !== undefined) lists.value = new Map([...lists.value, [id, found]]);
  }

  const during = (id: string, run: () => Promise<void>): Promise<void> => whileBusy(busy, id, run);

  /** Creates the bucket; resolves whether it was made, so the form can clear. */
  async function create(id: string, name: string): Promise<boolean> {
    let made = false;
    await during(id, async () => {
      const bucket = await tryCore('sites.native.buckets.error.create', () =>
        core().create({ id, kind: 'bucket', name }),
      );
      if (bucket === undefined) return;
      made = true;
      await load(id);
    });
    return made;
  }

  /** Empties, or removes, the bucket the dialog asks about, with the name the user typed. */
  async function drop(typed: string): Promise<void> {
    const asked = dropping.value;
    if (asked === null) return;
    const { id, name, remove } = asked;
    await during(id, async () => {
      const target = { id, kind: 'bucket' as const, name, typed };
      const done = await tryCore(`sites.native.buckets.error.${remove ? 'remove' : 'empty'}`, () =>
        remove ? core().remove(target) : core().empty(target),
      );
      if (done === undefined) return;
      dropping.value = null;
      await load(id);
    });
  }

  return { lists, busy, dropping, load, create, drop };
});

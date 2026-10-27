import type { CORE_METHODS, ResultOf } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import { manager, tryCore } from '../composables/context';

// Worktrees not running here (local sites Phase 3 plan §3.6): the Project's worktrees git lists that have no site yet,
// for the sidebar, and adopting one as a branch site of the user's own (never removed or reset by {brand}).

type Worktree = ResultOf<typeof CORE_METHODS, 'sites.branches.worktrees'>[number];

/** A worktree's test-id name: its branch, else its folder, as a slug. */
export function worktreeSlug(worktree: Worktree): string {
  const name = worktree.branch ?? worktree.path.split(/[\\/]/).filter(Boolean).at(-1) ?? 'worktree';
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export const useWorktreesStore = defineStore('sites.manager.worktrees', () => {
  const projectId = shallowRef<string | null>(null);
  const free = shallowRef<Worktree[]>([]);
  const adopting = shallowRef<string | null>(null);

  async function load(id: string | null): Promise<void> {
    projectId.value = id;
    if (id === null) {
      free.value = [];
      return;
    }
    // A Project without a repository, or one git can't list, simply has none to show.
    const found = await manager()
      .core.sites.branches.worktrees({ projectId: id })
      .catch(() => [] as Worktree[]);
    if (projectId.value === id) free.value = found.filter((worktree) => worktree.siteId === null);
  }

  async function adopt(worktree: Worktree): Promise<void> {
    const id = projectId.value;
    if (id === null) return;
    adopting.value = worktree.path;
    try {
      await tryCore('sites.worktrees.error', () =>
        manager().core.sites.branches.adopt({ projectId: id, path: worktree.path }),
      );
      await load(id);
    } finally {
      adopting.value = null;
    }
  }

  return { projectId, free, adopting, load, adopt };
});

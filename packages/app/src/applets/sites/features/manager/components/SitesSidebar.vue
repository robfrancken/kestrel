<script setup lang="ts">
import { GitBranch, MoreHorizontal, Plus } from '@lucide/vue';
import {
  CommonButton,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuTrigger,
} from '@suite/ui-kit';
import { computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { runBranchOf } from '../composables/commands';
import { useManagedStore } from '../stores/managed';
import { useNativeStore } from '../stores/native';
import { useSitesStore } from '../stores/sites';
import { useSystemStore } from '../stores/system';
import { useWorktreesStore, worktreeSlug } from '../stores/worktrees';
import { useManagerUiStore } from '../stores/ui';
import SiteItem from './SiteItem.vue';

// The sites sidebar (local sites design §4.5, §11.1): a Project is a workspace (UI design pass principle 9, UI-19), so
// it lists the window's Project's sites, or under No project the sites in no Project; with the Projects lab off, every
// site. Branch sites sit under their main site. Its header is the word "Sites" and a ··· menu of what the whole applet
// keeps (Runtimes, Native services, System integration). At the bottom, as on board OutSite v2, Run a branch of the
// Project's main site, when it has one, then Add a site (UI-12 item 5).
const { t } = useI18n();
const store = useSitesStore();
const ui = useManagerUiStore();
const managed = useManagedStore();
const system = useSystemStore();
const native = useNativeStore();
// Phase 3 plan §3.6: the active Project's worktrees git lists with no site yet, to adopt as the user's own.
const worktrees = useWorktreesStore();
watch(
  () => [store.projectId, store.shown.length] as const,
  ([projectId]) => void worktrees.load(projectId),
  { immediate: true },
);
/** The Project's main site, whose branches Run a branch starts. */
const main = computed(() =>
  store.projectId === null ? null : (store.shown.find((site) => site.branch === null) ?? null),
);
const folderOf = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

const HEADING = 'text-text-3 px-3 pt-3 pb-1 text-xs font-medium';
const EMPTY = 'text-text-3 px-3 py-1 text-xs';
</script>

<template>
  <aside
    class="flex h-full min-h-0 flex-col"
    :aria-label="t('sites.sidebar.label')"
    data-testid="sites.sidebar"
  >
    <!-- Its heading and Add a site as the other applets' side panels have them (the hunt of 2026-11-18). -->
    <div class="flex shrink-0 items-center justify-between pt-5 pr-1.5 pb-2.5 pl-4">
      <h2 class="text-text truncate text-sm font-semibold">{{ t('sites.sidebar.label') }}</h2>
      <CommonDropdownMenu>
        <CommonDropdownMenuTrigger as-child>
          <CommonButton
            size="icon-xs"
            variant="ghost"
            class="text-text-2"
            :aria-label="t('sites.sidebar.more')"
            data-testid="sites.sidebar.more"
          >
            <MoreHorizontal class="size-3.5" aria-hidden="true" />
          </CommonButton>
        </CommonDropdownMenuTrigger>
        <CommonDropdownMenuContent align="end">
          <CommonDropdownMenuItem data-testid="sites.runtimes.open" @select="managed.show()">{{
            t('sites.runtimes.title')
          }}</CommonDropdownMenuItem>
          <CommonDropdownMenuItem data-testid="sites.native.open" @select="native.show()">{{
            t('sites.native.title')
          }}</CommonDropdownMenuItem>
          <CommonDropdownMenuItem data-testid="sites.system.open" @select="system.show()">{{
            t('sites.system.title')
          }}</CommonDropdownMenuItem>
        </CommonDropdownMenuContent>
      </CommonDropdownMenu>
    </div>
    <div class="min-h-0 flex-1 overflow-auto px-1.5 pb-2">
      <section v-if="store.projectId !== null" data-testid="sites.sidebar.section.project">
        <ul>
          <SiteItem
            v-for="site in store.shown"
            :key="site.id"
            :site="site"
            :active="site.id === ui.shownId"
          />
        </ul>
        <p v-if="store.shown.length === 0 && store.loaded" :class="EMPTY">
          {{ t('sites.sidebar.projectEmpty') }}
        </p>
      </section>
      <section v-if="worktrees.free.length > 0" data-testid="sites.worktrees">
        <h3 :class="HEADING">{{ t('sites.worktrees.title') }}</h3>
        <ul>
          <li
            v-for="worktree in worktrees.free"
            :key="worktree.path"
            class="flex items-center gap-2 py-0.5 pr-1 pl-3 text-xs"
            :title="worktree.path"
          >
            <span class="text-text-2 min-w-0 flex-1 truncate">{{
              worktree.branch ?? folderOf(worktree.path)
            }}</span>
            <CommonButton
              size="xs"
              variant="ghost"
              :disabled-reason="worktrees.adopting !== null ? t('sites.worktrees.why.adopting') : undefined"
              :aria-label="
                t('sites.worktrees.adoptNamed', { name: worktree.branch ?? folderOf(worktree.path) })
              "
              :data-testid="`sites.worktree.${worktreeSlug(worktree)}.adopt`"
              @click="worktrees.adopt(worktree)"
              >{{ t('sites.worktrees.adopt') }}</CommonButton
            >
          </li>
        </ul>
      </section>
      <section v-if="store.projectId === null" data-testid="sites.sidebar.section.other">
        <button
          v-if="ui.shownId !== null"
          type="button"
          class="text-text-2 hover:text-text focus-visible:ring-ring mb-1 flex h-7 w-full items-center rounded-[9px] px-2.5 text-left text-xs outline-none focus-visible:ring-2"
          data-testid="sites.sidebar.all"
          @click="ui.showList()"
        >
          {{ t('sites.list.all') }}
        </button>
        <ul>
          <SiteItem
            v-for="site in store.shown"
            :key="site.id"
            :site="site"
            :active="site.id === ui.shownId"
          />
        </ul>
        <p v-if="store.shown.length === 0 && store.loaded" :class="EMPTY">
          {{ t('sites.sidebar.empty') }}
        </p>
      </section>
    </div>
    <div class="grid shrink-0 gap-1 px-3 pt-1 pb-3">
      <CommonButton
        v-if="main"
        variant="outline"
        size="sm"
        class="w-full"
        data-testid="sites.sidebar.runBranch"
        @click="runBranchOf(main)"
      >
        <GitBranch aria-hidden="true" />{{ t('sites.sidebar.runBranch') }}
      </CommonButton>
      <CommonButton
        :variant="main ? 'ghost' : 'outline'"
        size="sm"
        class="w-full"
        data-testid="sites.sidebar.add"
        @click="ui.openAdd()"
      >
        <Plus aria-hidden="true" />{{ t('sites.add.title') }}
      </CommonButton>
    </div>
  </aside>
</template>

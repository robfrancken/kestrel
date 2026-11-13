<script setup lang="ts">
import { MoreHorizontal } from '@lucide/vue';
import {
  CommonButton,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuTrigger,
} from '@suite/ui-kit';
import { computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { sidebarGroups } from '../composables/view';
import { useManagedStore } from '../stores/managed';
import { useNativeStore } from '../stores/native';
import { useSitesStore } from '../stores/sites';
import { useSystemStore } from '../stores/system';
import { useWorktreesStore, worktreeSlug } from '../stores/worktrees';
import { useManagerUiStore } from '../stores/ui';
import SiteItem from './SiteItem.vue';

// The sites sidebar (local sites design §4.5, §11.1): "This project" first while a Project is active, then the other
// sites; nothing is hidden. Branch sites sit under their main site. Its header is the word "Sites" and a ··· menu of
// what the whole applet keeps (Runtimes, Native services, System integration); its one worded action, Add a site,
// sits at the bottom, as on the UI-6 board "OutSite" (UI-12 item 5).
const { t } = useI18n();
const store = useSitesStore();
const ui = useManagerUiStore();
const managed = useManagedStore();
const system = useSystemStore();
const native = useNativeStore();
const groups = computed(() => sidebarGroups(store.sites, store.projectId));
// Phase 3 plan §3.6: the active Project's worktrees git lists with no site yet, to adopt as the user's own.
const worktrees = useWorktreesStore();
watch(
  () => [store.projectId, groups.value.project.length] as const,
  ([projectId]) => void worktrees.load(projectId),
  { immediate: true },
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
    <div class="flex h-[40px] shrink-0 items-center justify-between pr-1.5 pl-3">
      <h2 class="text-text-3 text-xs font-medium">{{ t('sites.sidebar.label') }}</h2>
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
        <h3 :class="HEADING">{{ t('sites.sidebar.project') }}</h3>
        <ul>
          <SiteItem
            v-for="site in groups.project"
            :key="site.id"
            :site="site"
            :active="site.id === ui.shownId"
          />
        </ul>
        <p v-if="groups.project.length === 0 && store.loaded" :class="EMPTY">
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
      <section data-testid="sites.sidebar.section.other">
        <h3 v-if="store.projectId !== null" :class="HEADING">{{ t('sites.sidebar.other') }}</h3>
        <ul>
          <SiteItem
            v-for="site in groups.other"
            :key="site.id"
            :site="site"
            :active="site.id === ui.shownId"
          />
        </ul>
        <p v-if="groups.other.length === 0 && store.loaded" :class="EMPTY">
          {{ t(store.projectId === null ? 'sites.sidebar.empty' : 'sites.sidebar.otherEmpty') }}
        </p>
      </section>
    </div>
    <div class="shrink-0 px-3 pt-1 pb-3">
      <CommonButton
        variant="secondary"
        size="sm"
        class="w-full"
        data-testid="sites.sidebar.add"
        @click="ui.openAdd()"
        >{{ t('sites.add.title') }}</CommonButton
      >
    </div>
  </aside>
</template>

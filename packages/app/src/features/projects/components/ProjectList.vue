<script setup lang="ts">
import { CommonButton, CommonPageHeader } from '@suite/ui-kit';
import { ChevronRight, FolderOpen } from '@lucide/vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { openFolderAsProject } from '../composables/actions';
import { showProject } from '../composables/page';
import { useProjectsStore } from '../stores/projects';

// "All projects" (UI design pass, UI-9; principle 3, lists first): every Project as a row with its folder, each opening
// its page. With none, the one way in is Open folder as Project… (UI clarity audit 2, item 18).
const ctx = useShell();
const { t } = useI18n();
const store = useProjectsStore();
</script>

<template>
  <div class="flex flex-col gap-7" data-testid="projects.list">
    <CommonPageHeader :menu-label="t('projects.page.listMore')">
      <template #title>{{ t('projects.overview.title') }}</template>
      <template #status>
        <p class="text-text-2 m-0 text-[15px]">
          {{ t('projects.page.count', { count: store.projects.length }, store.projects.length) }}
        </p>
      </template>
      <template v-if="store.projects.length > 0" #actions>
        <CommonButton data-testid="projects.list.open" @click="openFolderAsProject(ctx)">{{
          t('projects.command.open')
        }}</CommonButton>
      </template>
    </CommonPageHeader>

    <ul v-if="store.projects.length > 0" class="grid" :aria-label="t('projects.overview.list')">
      <li v-for="item in store.projects" :key="item.id" class="border-line-faint border-b">
        <button
          type="button"
          class="hover:bg-surface-1 focus-visible:ring-ring/50 flex min-h-14 w-full items-center gap-4 rounded-md px-2 text-start outline-none focus-visible:ring-3"
          :aria-current="store.active?.project.id === item.id ? 'true' : undefined"
          :data-testid="`projects.overview.project.${item.id}`"
          @click="showProject(ctx.pages, item.id)"
        >
          <span class="grid min-w-0 flex-1">
            <span class="truncate font-medium" translate="no">{{ item.name }}</span>
            <span class="text-text-3 truncate font-mono text-xs" translate="no">{{ item.rootPath }}</span>
          </span>
          <span v-if="item.missing" class="text-danger text-[13px]">{{ t('projects.picker.missing') }}</span>
          <span v-else-if="store.active?.project.id === item.id" class="text-text-2 text-[13px]">{{
            t('projects.home.projects.active')
          }}</span>
          <ChevronRight class="text-text-3 size-4 shrink-0" aria-hidden="true" />
        </button>
      </li>
    </ul>
    <div v-else class="grid justify-items-start gap-3" data-testid="projects.overview.empty">
      <p class="text-text-2 m-0">{{ t('projects.overview.empty') }}</p>
      <CommonButton data-testid="projects.overview.empty.open" @click="openFolderAsProject(ctx)">
        <FolderOpen aria-hidden="true" />{{ t('projects.command.open') }}
      </CommonButton>
    </div>
  </div>
</template>

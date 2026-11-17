<script setup lang="ts">
import { CommonBadge, CommonButton, CommonListCard, CommonListRow } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import type { HomeProjectChoice } from '#app/shell/types';
import { useShellInternal } from '#app/shell/use-shell';

// Home with Projects but none picked (the hunt of 2026-11-17): the Projects to pick from, as the sidebar picker lists
// them (the name, the folder, a dot per environment, and why one can't open), and Open a project folder… under them.
// Picking one makes it the window's Project, and Home becomes its own. The first-run welcome is for no Projects at all.
defineProps<{ choices: readonly HomeProjectChoice[] }>();
const emit = defineEmits<{ pick: [projectId: string] }>();
const shell = useShellInternal();
const { t } = useI18n();

const openFolder = () => void shell.commands.execute('projects.open').catch(() => undefined);
</script>

<template>
  <div class="flex min-w-0 flex-1 justify-center px-8 pt-[88px] pb-12" data-testid="home.pick">
    <div class="flex w-full max-w-[640px] flex-col gap-5">
      <div class="flex flex-col items-center gap-1.5 text-center">
        <h1 class="text-text m-0 text-2xl font-semibold">{{ t('shell.home.pick.title') }}</h1>
        <p class="text-text-2 m-0 text-sm">{{ t('shell.home.pick.description') }}</p>
      </div>
      <CommonListCard :title="t('shell.home.pick.projects')" :count="choices.length">
        <ul class="m-0 list-none p-0">
          <li v-for="choice in choices" :key="choice.id">
            <CommonListRow
              :interactive="!choice.missing"
              :title="choice.folder"
              :data-testid="`home.pick.project.${choice.id}`"
              @click="!choice.missing && emit('pick', choice.id)"
            >
              <template #title>
                <span translate="no">{{ choice.name }}</span>
              </template>
              <template #meta>
                <span class="text-text-3 min-w-0 truncate font-mono text-xs" translate="no">{{
                  choice.folder
                }}</span>
                <span class="flex shrink-0 gap-1" aria-hidden="true">
                  <span
                    v-for="(tag, index) in choice.tags"
                    :key="index"
                    class="size-1.5 rounded-full"
                    :style="{ background: `var(--env-${tag})` }"
                  />
                </span>
              </template>
              <template v-if="choice.missing || choice.fileError" #trailing>
                <CommonBadge v-if="choice.missing" tone="neutral" :dot="false">{{
                  t('shell.home.pick.missing')
                }}</CommonBadge>
                <CommonBadge v-else tone="danger" :dot="false">{{
                  t('shell.home.pick.fileError')
                }}</CommonBadge>
              </template>
            </CommonListRow>
          </li>
        </ul>
      </CommonListCard>
      <CommonButton
        v-if="shell.commands.enabled('projects.open')"
        variant="outline"
        class="self-center"
        data-testid="home.pick.open"
        @click="openFolder"
      >
        {{ t('shell.home.pick.open') }}
      </CommonButton>
    </div>
  </div>
</template>

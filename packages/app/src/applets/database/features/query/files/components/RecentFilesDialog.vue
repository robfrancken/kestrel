<script setup lang="ts">
import {
  CommonButton,
  CommonCommandDialog,
  CommonCommandEmpty,
  CommonCommandGroup,
  CommonCommandInput,
  CommonCommandItem,
  CommonCommandList,
} from '@suite/ui-kit';
import { computed } from 'vue';

import { fileHome } from '../home';
import { fileName, folderOf, tildePath } from '../paths';
import type { RecentFilesState } from '../recent-dialog';

// `query.openRecentFile` (database 1.x §6.1): the recent files, newest first, filterable, with Clear list. It runs
// in the feature's own small app (see feature.ts), so the shell's translate function comes in as a prop.
const props = defineProps<{
  state: RecentFilesState;
  t: (key: string, params?: Record<string, unknown>) => string;
}>();
const open = computed({
  get: () => props.state.open.value,
  set: (value: boolean) => (value ? undefined : props.state.hide()),
});
const entries = computed(() => props.state.entries.value);
</script>

<template>
  <CommonCommandDialog
    v-model:open="open"
    :title="t('query.file.recent.title')"
    :description="t('query.file.recent.description')"
  >
    <CommonCommandInput :placeholder="t('query.file.recent.filter')" data-testid="query.file.recent.filter" />
    <CommonCommandList data-testid="query.file.recent.list">
      <p
        v-if="entries.length === 0"
        class="text-text-2 px-3 py-6 text-center text-sm"
        data-testid="query.file.recent.empty"
      >
        {{ t('query.file.recent.empty') }}
      </p>
      <CommonCommandEmpty v-else>{{ t('query.file.recent.noMatch') }}</CommonCommandEmpty>
      <CommonCommandGroup>
        <CommonCommandItem
          v-for="(entry, index) in entries"
          :key="entry.path"
          :value="entry.path"
          :title="entry.path"
          :data-testid="`query.file.recent.item.${index}`"
          @select="state.choose(entry.path)"
        >
          <span class="min-w-0 truncate">{{ fileName(entry.path) }}</span>
          <span class="text-text-3 ml-auto min-w-0 truncate pl-3 text-xs">
            {{ tildePath(folderOf(entry.path), fileHome()) }}
          </span>
        </CommonCommandItem>
      </CommonCommandGroup>
    </CommonCommandList>
    <div v-if="entries.length > 0" class="border-line flex justify-end border-t p-2">
      <CommonButton size="sm" variant="ghost" data-testid="query.file.recent.clear" @click="state.clear()">
        {{ t('query.file.recent.clear') }}
      </CommonButton>
    </div>
  </CommonCommandDialog>
</template>

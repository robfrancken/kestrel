<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import type { QueryTab } from '#app/applets/database/features/query/composables/tab-controller';
import { fileName } from '../paths';

// When the disk disagrees with a file tab (database 1.x §6.1): changed on disk while the tab is modified, gone, or
// newer than the version a save expected. A modified tab is never reloaded without the user choosing Reload. A read or
// a save that failed shows here too, with why: it needs a decision, so it is the page's notice, not a toast (UI-14).
const props = defineProps<{ tab: QueryTab }>();
const { t } = useI18n();
const shell = useShell();
const backing = props.tab.file;
const banner = computed(() => backing.banner.value);
const failure = computed(() => backing.failure.value);
const name = computed(() => failure.value?.name ?? fileName(backing.current()?.path ?? ''));

const run = (work: Promise<unknown>): void => void work.catch(() => undefined);
const saveAs = () => run(shell.commands.execute('query.saveFileAs', { tabId: props.tab.id }));
const close = () => run(shell.tabs.close(props.tab.id));
</script>

<template>
  <div
    v-if="banner"
    class="bg-surface-2 border-line flex flex-wrap items-center gap-2 border-b px-3 py-1.5 text-sm"
    role="status"
    :data-banner="banner"
    data-testid="query.file.banner"
  >
    <span class="text-text min-w-0 flex-1" data-testid="query.file.banner.message">
      {{ t(`query.file.banner.${banner}`, { name, reason: failure?.reason ?? '' }) }}
    </span>
    <template v-if="banner === 'changedOnDisk'">
      <CommonButton
        size="sm"
        variant="outline"
        data-testid="query.file.banner.reload"
        @click="run(backing.reload())"
      >
        {{ t('query.file.banner.reload') }}
      </CommonButton>
      <CommonButton
        size="sm"
        :title="t('query.file.banner.keepHelp')"
        data-testid="query.file.banner.keep"
        @click="backing.keepMine()"
      >
        {{ t('query.file.banner.keep') }}
      </CommonButton>
    </template>
    <template v-else-if="banner === 'deleted'">
      <CommonButton size="sm" data-testid="query.file.banner.save" @click="run(backing.save())">
        {{ t('query.file.banner.save') }}
      </CommonButton>
      <CommonButton size="sm" variant="outline" data-testid="query.file.banner.saveAs" @click="saveAs">
        {{ t('query.file.banner.saveAs') }}
      </CommonButton>
      <CommonButton size="sm" variant="outline" data-testid="query.file.banner.close" @click="close">
        {{ t('query.file.banner.close') }}
      </CommonButton>
    </template>
    <template v-else-if="banner === 'readFailed' || banner === 'saveFailed'">
      <CommonButton
        v-if="banner === 'readFailed' || backing.current()"
        size="sm"
        variant="outline"
        data-testid="query.file.banner.retry"
        @click="run(banner === 'readFailed' ? backing.reload() : backing.save())"
      >
        {{ t('query.file.banner.retry') }}
      </CommonButton>
      <CommonButton
        v-if="banner === 'saveFailed'"
        size="sm"
        variant="outline"
        data-testid="query.file.banner.saveAs"
        @click="saveAs"
      >
        {{ t('query.file.banner.saveAs') }}
      </CommonButton>
      <CommonButton
        size="sm"
        variant="ghost"
        data-testid="query.file.banner.dismiss"
        @click="backing.dismiss()"
      >
        {{ t('query.file.banner.dismiss') }}
      </CommonButton>
    </template>
    <template v-else>
      <CommonButton
        size="sm"
        variant="destructive"
        data-testid="query.file.banner.overwrite"
        @click="run(backing.save({ overwrite: true }))"
      >
        {{ t('query.file.banner.overwrite') }}
      </CommonButton>
      <CommonButton
        size="sm"
        variant="outline"
        data-testid="query.file.banner.reload"
        @click="run(backing.reload())"
      >
        {{ t('query.file.banner.reload') }}
      </CommonButton>
      <CommonButton
        size="sm"
        variant="ghost"
        data-testid="query.file.banner.cancel"
        @click="backing.dismiss()"
      >
        {{ t('query.file.banner.cancel') }}
      </CommonButton>
    </template>
  </div>
</template>

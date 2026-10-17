<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { FolderPlus, Plus, Search } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import { useShellInternal } from '#app/shell/use-shell';

// Home's first row (approved canvas): a wide field that opens the command palette, then New project (outlined) and New
// connection, the one primary button. Each button shows while its command can run, so New project goes with
// labs.projects.
const shell = useShellInternal();
const { t } = useI18n();
const canCreateProject = computed(() => shell.commands.enabled('projects.open'));
const canCreateConnection = computed(() => shell.commands.enabled('connections.new'));

function run(commandId: string): void {
  void shell.commands.execute(commandId).catch(() => undefined);
}
</script>

<template>
  <div class="flex flex-wrap items-center gap-3">
    <CommonButton
      variant="outline"
      class="bg-surface-1 dark:bg-surface-1 text-text-3 hover:text-text-2 h-[40px] max-w-[620px] min-w-[240px] flex-1 justify-start gap-3 rounded-xl pr-2 pl-[13px] text-[calc(var(--suite-ui-font-size)*13.5/13)] font-normal"
      data-testid="home.search"
      @click="run('app.commandPalette')"
    >
      <Search class="text-text-2 size-4" aria-hidden="true" />
      <span class="flex-1 truncate text-left">{{ t('shell.home.search') }}</span>
      <ShortcutHint command-id="app.commandPalette" />
    </CommonButton>
    <span class="flex-1" />
    <CommonButton
      v-if="canCreateProject"
      variant="outline"
      data-testid="home.action.newProject"
      @click="run('projects.open')"
    >
      <FolderPlus aria-hidden="true" />{{ t('shell.home.newProject') }}
    </CommonButton>
    <CommonButton
      v-if="canCreateConnection"
      variant="default"
      data-testid="home.action.newConnection"
      @click="run('connections.new')"
    >
      <Plus aria-hidden="true" />{{ t('shell.home.newConnection') }}
    </CommonButton>
  </div>
</template>

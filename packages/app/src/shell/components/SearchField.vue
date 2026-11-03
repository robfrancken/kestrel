<script setup lang="ts">
import { CommonButton, CommonTooltip, CommonTooltipContent, CommonTooltipTrigger } from '@suite/ui-kit';
import { Search } from '@lucide/vue';
import { useI18n } from 'vue-i18n';

import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import { useShellInternal } from '../use-shell';

// The title bar's "Search or run a command" field (design-language design §3 item 1): a button that opens the command
// palette, showing the palette's real shortcut. Below 760 px it is an icon button with the same accessible name, and
// its tooltip (the title bar's provider) says what it does.
const shell = useShellInternal();
const { t } = useI18n();
</script>

<template>
  <CommonTooltip>
    <CommonTooltipTrigger as-child>
      <CommonButton
        variant="outline"
        class="bg-surface-1 border-line-strong text-text-3 hover:text-text-2 h-[28px] w-[28px] shrink-0 gap-2 rounded-md px-0 font-normal min-[760px]:w-auto min-[760px]:min-w-[250px] min-[760px]:justify-start min-[760px]:pr-1.5 min-[760px]:pl-2.5"
        :aria-label="t('shell.titlebar.search')"
        style="-webkit-app-region: no-drag"
        data-testid="shell.titlebar.search"
        @click="shell.commands.execute('app.commandPalette').catch(() => undefined)"
      >
        <Search class="size-[13px] shrink-0" aria-hidden="true" />
        <span class="hidden flex-1 text-left min-[760px]:inline">{{ t('shell.titlebar.search') }}</span>
        <ShortcutHint class="hidden min-[760px]:inline-flex" command-id="app.commandPalette" />
      </CommonButton>
    </CommonTooltipTrigger>
    <CommonTooltipContent class="flex items-center gap-2" data-testid="shell.titlebar.search.tooltip">
      <span>{{ t('shell.titlebar.searchTip') }}</span>
      <ShortcutHint command-id="app.commandPalette" />
    </CommonTooltipContent>
  </CommonTooltip>
</template>

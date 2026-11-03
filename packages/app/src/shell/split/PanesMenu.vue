<script setup lang="ts">
import {
  CommonButton,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuTrigger,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { titleOf } from '../tabs/title';
import { useShellInternal } from '../use-shell';
import { panes } from './model';

// The Panes menu of a window too small for its panes (WP 5.14, plan §2.9): which pane shows, and every pane to switch
// to, each named by its front tab. Picking one runs Focus pane N, so it announces and focuses as the keys do.
defineProps<{ number: number; count: number }>();
const shell = useShellInternal();
const { t } = useI18n();
const entries = computed(() => {
  const layout = shell.workspace.activeBucket?.groups;
  return (layout ? panes(layout.root) : []).map((pane, i) => {
    const tab = shell.workspace.tabs.find((candidate) => candidate.id === pane.activeTabId);
    return {
      n: i + 1,
      label: tab
        ? t('shell.split.paneItem', { n: i + 1, title: titleOf(shell.registry, tab) })
        : t('shell.split.paneEmpty', { n: i + 1 }),
    };
  });
});
const pick = (n: number): void =>
  void shell.commands.run(`app.focusPane${n}`, undefined, 'menu').catch(() => undefined);
</script>

<template>
  <CommonDropdownMenu>
    <CommonDropdownMenuTrigger as-child>
      <CommonButton
        size="sm"
        variant="ghost"
        class="text-text-2 mb-[5px]"
        :title="t('shell.split.panesTip')"
        data-testid="shell.split.panes"
      >
        {{ t('shell.split.panes', { n: number, count }) }}
      </CommonButton>
    </CommonDropdownMenuTrigger>
    <CommonDropdownMenuContent align="end">
      <CommonDropdownMenuItem
        v-for="entry in entries"
        :key="entry.n"
        :data-testid="`shell.split.panes.${entry.n}`"
        @select="pick(entry.n)"
      >
        {{ entry.label }}
      </CommonDropdownMenuItem>
    </CommonDropdownMenuContent>
  </CommonDropdownMenu>
</template>

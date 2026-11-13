<script setup lang="ts">
import {
  CommonButton,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuTrigger,
} from '@suite/ui-kit';
import { MoreHorizontal } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShellInternal } from '#app/shell/use-shell';

// The Keyboard shortcuts page's ··· menu, in its header (UI-13, board SetShortcuts): Reset all shortcuts, with a line
// under it saying how many it resets, or why it is off (UI clarity, pass 2). It asks first, once however often it is
// pressed.
const shell = useShellInternal();
const { t } = useI18n();

const changed = computed(() => Object.keys(shell.settings.settings['keymap.overrides']).length);
const hint = computed(() =>
  changed.value === 0
    ? t('settings.keymap.resetAllNone')
    : t('settings.keymap.resetAllTip', { count: changed.value }, changed.value),
);

// Set before the confirm, so a double press asks, and resets, once.
let resetting = false;

async function resetAll(): Promise<void> {
  if (resetting) return;
  resetting = true;
  try {
    const ok = await shell.dialogs.confirm({
      title: t('settings.keymap.resetAllTitle'),
      message: t('settings.keymap.resetAllMessage'),
      confirmLabel: t('settings.keymap.resetAllConfirm'),
      destructive: true,
    });
    if (ok) await shell.settings.set('keymap.overrides', {});
  } finally {
    resetting = false;
  }
}
</script>

<template>
  <CommonDropdownMenu>
    <CommonDropdownMenuTrigger as-child>
      <CommonButton
        variant="ghost"
        size="icon-sm"
        :aria-label="t('settings.keymap.more')"
        data-testid="settings.keymap.more"
      >
        <MoreHorizontal aria-hidden="true" />
      </CommonButton>
    </CommonDropdownMenuTrigger>
    <CommonDropdownMenuContent align="end" class="w-72">
      <CommonDropdownMenuItem
        class="flex-col items-start gap-0.5"
        :disabled="changed === 0"
        data-testid="settings.keymap.resetAll"
        @select="resetAll().catch(() => undefined)"
      >
        <span>{{ t('settings.keymap.resetAll') }}</span>
        <span class="text-text-2 text-xs" data-testid="settings.keymap.resetAll.hint">{{ hint }}</span>
      </CommonDropdownMenuItem>
    </CommonDropdownMenuContent>
  </CommonDropdownMenu>
</template>

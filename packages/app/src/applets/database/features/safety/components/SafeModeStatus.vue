<script setup lang="ts">
import { Lock, LockOpen } from '@lucide/vue';
import type { SafeModeLevel } from '@suite/contracts';
import {
  CommonButton,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuLabel,
  CommonDropdownMenuRadioGroup,
  CommonDropdownMenuRadioItem,
  CommonDropdownMenuSeparator,
  CommonDropdownMenuTrigger,
} from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useConnectionsStore } from '#app/shell/stores/connections';
import { useSettingsStore } from '#app/shell/stores/settings';
import { useShell } from '#app/shell/use-shell';
import { effectiveLevel, LEVELS, levelKey } from '../composables/levels';
import { statusMenuOpen } from '../composables/safety';
import SafeModeHelp from './SafeModeHelp.vue';

// The safe-mode status item (WP 2.6 items 2 and 4): a lock and the level; its menu changes the level. The menu names the
// connection the level is saved with, and says the Project environment doesn't set it (UI clarity audit 2, item 16).
const shell = useShell();
const { t } = useI18n();
const connections = useConnectionsStore();
const settings = useSettingsStore();
const helpOpen = shallowRef(false);

const config = computed(() => connections.active);
const level = computed<SafeModeLevel | null>(() => {
  const fromContext = shell.context.get('safety.level');
  if (fromContext) return fromContext;
  const c = config.value;
  return c ? effectiveLevel(c.safeMode, c.environment, settings.settings['safety.defaultLevels']) : null;
});
const environmentDefault = computed(() =>
  config.value ? settings.settings['safety.defaultLevels'][config.value.environment] : null,
);

function choose(value: unknown): void {
  if (typeof value !== 'string' || value === config.value?.safeMode) return;
  void shell.commands
    .execute('safety.changeLevel', { level: value as SafeModeLevel | 'default' })
    .catch(() => undefined);
}

function showHelp(): void {
  // After the menu has closed and given focus back, so the popover isn't dismissed by that focus change.
  setTimeout(() => (helpOpen.value = true), 0);
}
</script>

<template>
  <div v-if="level" class="flex items-center gap-0.5">
    <CommonDropdownMenu v-model:open="statusMenuOpen">
      <CommonDropdownMenuTrigger as-child>
        <CommonButton
          variant="ghost"
          size="xs"
          class="h-5 font-normal"
          :class="level === 'readOnly' ? 'text-text font-medium' : 'text-text-2'"
          :aria-label="t('safety.status.label', { level: t(levelKey(level)) })"
          :title="t('safety.status.label', { level: t(levelKey(level)) })"
          data-testid="safety.status.trigger"
        >
          <LockOpen
            v-if="level === 'off'"
            class="size-[13px]"
            aria-hidden="true"
            data-testid="safety.status.icon"
          />
          <Lock v-else class="size-[13px]" aria-hidden="true" data-testid="safety.status.icon" />
          <span data-testid="safety.status.label">{{ t(levelKey(level)) }}</span>
        </CommonButton>
      </CommonDropdownMenuTrigger>
      <CommonDropdownMenuContent side="top" align="start" data-testid="safety.status.menu">
        <CommonDropdownMenuLabel class="grid max-w-72 gap-0.5" data-testid="safety.status.menuHeader">
          <span class="truncate" data-testid="safety.status.menuTitle">{{
            config
              ? t('safety.status.menuTitle', { connection: config.name })
              : t('safety.status.menuTitleNone')
          }}</span>
          <span class="text-text-3 text-xs font-normal" data-testid="safety.status.menuHelp">{{
            t('safety.status.menuHelp')
          }}</span>
        </CommonDropdownMenuLabel>
        <CommonDropdownMenuRadioGroup :model-value="config?.safeMode ?? ''" @update:model-value="choose">
          <CommonDropdownMenuRadioItem value="default" data-testid="safety.status.level.default">{{
            t('safety.status.environmentDefault', {
              level: environmentDefault ? t(levelKey(environmentDefault)) : '',
            })
          }}</CommonDropdownMenuRadioItem>
          <CommonDropdownMenuRadioItem
            v-for="option in LEVELS"
            :key="option"
            :value="option"
            :data-testid="`safety.status.level.${option}`"
            >{{ t(levelKey(option)) }}</CommonDropdownMenuRadioItem
          >
        </CommonDropdownMenuRadioGroup>
        <CommonDropdownMenuSeparator />
        <CommonDropdownMenuItem data-testid="safety.status.menu.help" @select="showHelp">{{
          t('safety.help.title')
        }}</CommonDropdownMenuItem>
      </CommonDropdownMenuContent>
    </CommonDropdownMenu>
    <SafeModeHelp v-model:open="helpOpen" />
  </div>
</template>

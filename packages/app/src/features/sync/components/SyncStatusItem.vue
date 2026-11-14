<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { CloudAlert, RefreshCw } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useCore, useShell } from '#app/shell/use-shell';
import { useSync } from '../composables/status';

// The status bar's sync item (WP 5.20 plan §3.9): shown while sync is on, with its state and how many items wait for
// review. It opens Settings → Sync.

const shell = useShell();
const { t } = useI18n();
const sync = useSync(useCore());
void sync.load();

const status = computed(() => sync.status.value);
const waiting = computed(() => (status.value ? status.value.items.conflicts + status.value.items.held : 0));
const trouble = computed(() => status.value?.state === 'error' || status.value?.state === 'needsPassphrase');
const label = computed(() =>
  t(
    'sync.statusItem.label',
    { state: t(`sync.state.${status.value?.state ?? 'off'}`), count: waiting.value },
    waiting.value,
  ),
);
const open = (): void =>
  void shell.commands.execute('settings.open', { section: 'sync' }).catch(() => undefined);
</script>

<template>
  <CommonButton
    v-if="status && status.state !== 'off'"
    size="sm"
    variant="ghost"
    class="h-6 gap-1.5 px-2 text-xs"
    :aria-label="label"
    :title="t('sync.statusItem.tooltip', { label })"
    data-testid="sync.statusItem"
    @click="open"
  >
    <CloudAlert v-if="trouble" class="size-3.5" aria-hidden="true" />
    <RefreshCw
      v-else
      class="size-3.5"
      :class="{ 'animate-spin': status.state === 'syncing' }"
      aria-hidden="true"
    />
    <span v-if="waiting > 0" class="tabular-nums" data-testid="sync.statusItem.count">{{ waiting }}</span>
  </CommonButton>
</template>

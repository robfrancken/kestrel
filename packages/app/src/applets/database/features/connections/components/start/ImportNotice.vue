<script setup lang="ts">
import { CommonButton, CommonCard, CommonIconTile } from '@suite/ui-kit';
import { Layers } from '@lucide/vue';
import { computed, onMounted, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { foundApps, useDetectedApps } from '#app/shared/composables/detected-apps';
import { focusTestId } from '#app/shared/focus';
import { useCore, useShell } from '#app/shell/use-shell';
import { useCount } from './count';

// The start page's quiet card about other apps' connections (UI-21, board NebList): which apps on this computer have
// connections to bring in, and one button that opens the import feature's wizard, at the app when there is only one.
// Once asked, it stays quiet until another app turns up; the ··· menu still offers the import (StartHeader.vue).
// The card goes as the wizard opens, so the wizard returns focus to that ··· when it closes (the keyboard hunt of
// 2026-11-18).
const ASKED_KEY = 'connections.importNotice.asked';

const ctx = useShell();
const core = useCore();
const { t, locale } = useI18n();
const count = useCount();
const apps = useDetectedApps(ctx);
const asked = shallowRef<ReadonlySet<string> | null>(null);

onMounted(async () => {
  const { value } = await core.uiState.get({ key: ASKED_KEY }).catch(() => ({ value: [] }));
  asked.value = new Set(Array.isArray(value) ? value.filter((v) => typeof v === 'string') : []);
});

const found = computed(() => foundApps(apps.value, locale.value));
const shown = computed(
  () => asked.value !== null && found.value.sources.some((source) => !(asked.value?.has(source) ?? false)),
);
const counted = computed(() =>
  t('connections.importNotice.found', { connections: count(found.value.count) }),
);

function bringIn(): void {
  asked.value = new Set([...(asked.value ?? []), ...found.value.sources]);
  void core.uiState.set({ key: ASKED_KEY, value: [...asked.value] }).catch(() => undefined);
  focusTestId('connections.welcome.header.more');
  void ctx.commands.execute('connections.importExternal', found.value.importArgs).catch(() => undefined);
}
</script>

<template>
  <CommonCard
    v-if="shown"
    class="flex-row items-center gap-3 px-3.5 py-3"
    role="status"
    data-testid="connections.importNotice"
  >
    <CommonIconTile :size="32"><Layers aria-hidden="true" /></CommonIconTile>
    <p class="m-0 min-w-0 flex-1">
      <b class="font-medium">{{ counted }}</b>
      {{ ' ' }}
      <span class="text-text-2">{{ t('connections.importNotice.foundIn', { apps: found.names }) }}</span>
    </p>
    <CommonButton
      variant="outline"
      size="sm"
      data-testid="connections.importNotice.action"
      @click="bringIn"
      >{{ t('connections.importNotice.action') }}</CommonButton
    >
  </CommonCard>
</template>

<script setup lang="ts">
import { CommonButton, CommonNotice } from '@suite/ui-kit';
import { computed, onMounted, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { foundApps, useDetectedApps } from '#app/shared/composables/detected-apps';
import { useCore, useShell } from '#app/shell/use-shell';
import { useCount } from './count';

// The start page's quiet notice about other apps' connections (UI-4a, board NebList): which apps on this computer have
// connections to bring in, and one button that opens the import feature's wizard, at the app when there is only one.
// Once asked, it stays quiet until another app turns up; the ··· menu still offers the import (StartHeader.vue).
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
const sentence = computed(() =>
  t('connections.importNotice.found', {
    connections: count(found.value.count),
    apps: found.value.names,
  }),
);

function bringIn(): void {
  asked.value = new Set([...(asked.value ?? []), ...found.value.sources]);
  void core.uiState.set({ key: ASKED_KEY, value: [...asked.value] }).catch(() => undefined);
  void ctx.commands.execute('connections.importExternal', found.value.importArgs).catch(() => undefined);
}
</script>

<template>
  <CommonNotice v-if="shown" data-testid="connections.importNotice">
    {{ sentence }}
    <template #action>
      <CommonButton
        variant="outline"
        size="sm"
        data-testid="connections.importNotice.action"
        @click="bringIn"
        >{{ t('connections.importNotice.action') }}</CommonButton
      >
    </template>
  </CommonNotice>
</template>

<script setup lang="ts">
import { CommonButton, CommonNotice } from '@suite/ui-kit';
import { computed, onMounted, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useCore, useShell } from '#app/shell/use-shell';
import { useCount } from './count';
import { useDetectedApps } from './detected';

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

const found = computed(() => apps.value.filter((app) => app.status === 'found' && (app.count ?? 0) > 0));
const shown = computed(
  () => asked.value !== null && found.value.some((app) => !(asked.value?.has(app.source) ?? false)),
);
const sentence = computed(() =>
  t('connections.importNotice.found', {
    connections: count(found.value.reduce((sum, app) => sum + (app.count ?? 0), 0)),
    apps: new Intl.ListFormat(locale.value, { type: 'conjunction' }).format(
      found.value.map((app) => app.name),
    ),
  }),
);

function bringIn(): void {
  const sources = found.value.map((app) => app.source);
  asked.value = new Set([...(asked.value ?? []), ...sources]);
  void core.uiState.set({ key: ASKED_KEY, value: [...asked.value] }).catch(() => undefined);
  const [only] = sources;
  void ctx.commands
    .execute('connections.importExternal', sources.length === 1 ? { source: only } : undefined)
    .catch(() => undefined);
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

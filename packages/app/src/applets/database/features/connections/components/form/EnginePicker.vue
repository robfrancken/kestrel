<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EngineIcon from '#app/shared/components/EngineIcon.vue';
import { useConnectionDraftStore } from '#app/applets/database/features/connections/stores/draft';

// The engine, from drivers.list (WP 1.11 scope item 2). A radio group: arrows move between engines.
const store = useConnectionDraftStore();
const { t } = useI18n();

/**
 * Engines shipped as a preview, with their note: Amazon Redshift until WP 5.6 PR 7 checks it against a cluster, and SQL
 * Server until it is checked against a live server (WP 5.3).
 */
const PREVIEWS: Readonly<Record<string, string>> = {
  redshift: 'connections.form.preview.redshift',
  sqlserver: 'connections.form.preview.sqlserver',
};
const preview = computed(() => {
  const engine = store.draft?.engine;
  return engine === undefined ? null : (PREVIEWS[engine] ?? null);
});

function onKey(event: KeyboardEvent, index: number): void {
  const step =
    event.key === 'ArrowRight' || event.key === 'ArrowDown'
      ? 1
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
        ? -1
        : 0;
  if (step === 0) return;
  event.preventDefault();
  const next = store.drivers[(index + step + store.drivers.length) % store.drivers.length];
  if (!next) return;
  store.setEngine(next.engine);
  document.querySelector<HTMLElement>(`[data-testid="connections.form.engine.${next.engine}"]`)?.focus();
}
</script>

<template>
  <div class="flex flex-col gap-1.5">
    <div role="radiogroup" :aria-label="t('connections.form.engine')" class="flex flex-wrap gap-2">
      <CommonButton
        v-for="(driver, index) in store.drivers"
        :key="driver.engine"
        type="button"
        role="radio"
        :aria-checked="store.draft?.engine === driver.engine"
        :tabindex="store.draft?.engine === driver.engine ? 0 : -1"
        :variant="store.draft?.engine === driver.engine ? 'secondary' : 'outline'"
        :data-testid="`connections.form.engine.${driver.engine}`"
        @click="store.setEngine(driver.engine)"
        @keydown="onKey($event, index)"
      >
        <EngineIcon :engine="driver.engine" :size="14" />{{ driver.displayName }}
      </CommonButton>
    </div>
    <p v-if="preview" class="text-muted-foreground text-xs" data-testid="connections.form.engine.preview">
      <span class="font-medium">{{ t('connections.form.preview.label') }}</span> {{ t(preview) }}
    </p>
  </div>
</template>

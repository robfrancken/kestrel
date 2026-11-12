<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import EngineIcon from '#app/shared/components/EngineIcon.vue';
import { useConnectionDraftStore } from '#app/applets/database/features/connections/stores/draft';
import { useShell } from '#app/shell/use-shell';

// The kind of database, from drivers.list (WP 1.11 scope item 2): a row of choice buttons (UI-4a, board NebAdd), the
// four common engines first and "More…" for the rest, which shows every engine once picked or once the chosen one is
// another. A radio group: arrows move between the engines shown. An external driver that can't be connected (WP 5.1)
// stays listed but disabled, with its reason and the core's message as plain text. "Get more drivers…" goes to
// Settings → Drivers (WP 5.2).
const store = useConnectionDraftStore();
const shell = useShell();
const { t } = useI18n();

/** The engines shown before "More…". */
const COMMON: readonly string[] = ['postgres', 'mysql', 'mariadb', 'sqlite'];
const more = shallowRef(false);
const showAll = computed(() => more.value || (store.draft !== null && !COMMON.includes(store.draft.engine)));
const shown = computed(() =>
  showAll.value ? store.drivers : store.drivers.filter((driver) => COMMON.includes(driver.engine)),
);

/** Engines shipped as a preview, with their note: Amazon Redshift until WP 5.6 PR 7 checks it against a cluster. */
const PREVIEWS: Readonly<Record<string, string>> = { redshift: 'connections.form.preview.redshift' };
const preview = computed(() => {
  const engine = store.draft?.engine;
  return engine === undefined ? null : (PREVIEWS[engine] ?? null);
});

const unavailable = computed(() => shown.value.filter((driver) => driver.unavailable));

function choose(engine: string): void {
  if (store.drivers.find((d) => d.engine === engine)?.unavailable) return;
  store.setEngine(engine);
}

function onKey(event: KeyboardEvent, index: number): void {
  const step =
    event.key === 'ArrowRight' || event.key === 'ArrowDown'
      ? 1
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
        ? -1
        : 0;
  if (step === 0) return;
  event.preventDefault();
  const count = shown.value.length;
  // The next engine that can be chosen, past unavailable ones.
  let next: (typeof store.drivers)[number] | undefined;
  for (let offset = 1; offset < count && !next; offset++) {
    const candidate = shown.value[(index + step * offset + count * offset) % count];
    if (candidate && !candidate.unavailable) next = candidate;
  }
  if (!next) return;
  store.setEngine(next.engine);
  document.querySelector<HTMLElement>(`[data-testid="connections.form.engine.${next.engine}"]`)?.focus();
}
</script>

<template>
  <div class="flex flex-col gap-1.5">
    <div role="radiogroup" :aria-label="t('connections.form.engine')" class="flex flex-wrap gap-2">
      <CommonButton
        v-for="(driver, index) in shown"
        :key="driver.engine"
        type="button"
        role="radio"
        :aria-checked="store.draft?.engine === driver.engine"
        :tabindex="store.draft?.engine === driver.engine ? 0 : -1"
        :variant="store.draft?.engine === driver.engine ? 'default' : 'secondary'"
        :disabled="driver.unavailable !== undefined"
        :aria-describedby="driver.unavailable ? `connections-engine-unavailable-${driver.engine}` : undefined"
        :data-testid="`connections.form.engine.${driver.engine}`"
        @click="choose(driver.engine)"
        @keydown="onKey($event, index)"
      >
        <EngineIcon :engine="driver.engine" :size="14" /><span translate="no">{{ driver.displayName }}</span>
      </CommonButton>
      <CommonButton
        v-if="!showAll"
        type="button"
        variant="ghost"
        class="text-text-2"
        data-testid="connections.form.engine.more"
        @click="more = true"
        >{{ t('connections.form.moreEngines') }}</CommonButton
      >
    </div>
    <CommonButton
      v-if="showAll"
      type="button"
      variant="link"
      class="text-text-2 hover:text-text h-auto self-start p-0 text-xs underline"
      data-testid="connections.form.engine.getMore"
      @click="shell.commands.execute('settings.open', { section: 'drivers' })"
      >{{ t('connections.form.getMore') }}</CommonButton
    >
    <p
      v-for="driver in unavailable"
      :id="`connections-engine-unavailable-${driver.engine}`"
      :key="driver.engine"
      class="text-muted-foreground text-xs"
      :data-testid="`connections.form.engine.${driver.engine}.unavailable`"
    >
      <span class="font-medium">{{
        t('connections.form.engineUnavailableLabel', {
          name: driver.displayName,
          reason: t(`connections.form.engineUnavailable.${driver.unavailable?.reason}`),
        })
      }}</span>
      {{ driver.unavailable?.message }}
    </p>
    <p v-if="preview" class="text-muted-foreground text-xs" data-testid="connections.form.engine.preview">
      <span class="font-medium">{{ t('connections.form.preview.label') }}</span> {{ t(preview) }}
    </p>
  </div>
</template>

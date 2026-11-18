<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useConnectionDraftStore } from '#app/applets/database/features/connections/stores/draft';
import { useShell } from '#app/shell/use-shell';

// The kind of database, from drivers.list (WP 1.11 scope item 2): a row of engine cards (UI-27, board NebAdd: the
// name, the chosen one ringed), the four common engines first and "+N more" for the rest, which shows every engine once picked or once the chosen one is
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
const common = computed(() => store.drivers.filter((driver) => COMMON.includes(driver.engine)));
// "+N more" appends the rest after the common four, which stay where they were.
const shown = computed(() =>
  showAll.value
    ? [...common.value, ...store.drivers.filter((driver) => !COMMON.includes(driver.engine))]
    : common.value,
);

/** Engines shipped as a preview, with their note: Amazon Redshift until WP 5.6 PR 7 checks it against a cluster. */
const PREVIEWS: Readonly<Record<string, string>> = { redshift: 'connections.form.preview.redshift' };
const preview = computed(() => {
  const engine = store.draft?.engine;
  return engine === undefined ? null : (PREVIEWS[engine] ?? null);
});

const hidden = computed(() => store.drivers.length - shown.value.length);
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
    <div
      role="radiogroup"
      :aria-label="t('connections.form.engine')"
      class="grid grid-cols-[repeat(auto-fit,minmax(120px,1fr))] gap-2"
    >
      <CommonButton
        v-for="(driver, index) in shown"
        :key="driver.engine"
        type="button"
        role="radio"
        :aria-checked="store.draft?.engine === driver.engine"
        :tabindex="store.draft?.engine === driver.engine ? 0 : -1"
        variant="outline"
        class="bg-background h-auto flex-col gap-2 rounded-[12px] py-4 font-medium aria-checked:ring-2 aria-checked:ring-accent-ring"
        :disabled="driver.unavailable !== undefined"
        :aria-describedby="driver.unavailable ? `connections-engine-unavailable-${driver.engine}` : undefined"
        :data-testid="`connections.form.engine.${driver.engine}`"
        @click="choose(driver.engine)"
        @keydown="onKey($event, index)"
      >
        <span class="max-w-full truncate" translate="no">{{ driver.displayName }}</span>
      </CommonButton>
      <CommonButton
        v-if="!showAll"
        type="button"
        variant="ghost"
        class="bg-neutral-soft text-text-2 h-auto rounded-[12px] py-4"
        data-testid="connections.form.engine.more"
        @click="more = true"
        >{{ t('connections.form.moreEngines', { count: hidden }) }}</CommonButton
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

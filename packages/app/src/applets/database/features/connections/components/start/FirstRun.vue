<script setup lang="ts">
import { toSuiteError, type DriverInfo } from '@suite/contracts';
import { CommonButton, CommonInput } from '@suite/ui-kit';
import { Database, Link } from '@lucide/vue';
import { onMounted, shallowRef, useId } from 'vue';
import { useI18n } from 'vue-i18n';

import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import { useCore, useShell } from '#app/shell/use-shell';
import { openFormFromUrl } from '#app/applets/database/features/connections/composables/quick-connect';
import { useConnectionsUiStore } from '#app/applets/database/features/connections/stores/ui';
import EngineBadge from '../EngineBadge.vue';
import ImportPanel from './ImportPanel.vue';
import { LINK } from './styles';

// The first run, with no connections yet (approved design): one tile per installed driver opening the form with that
// engine chosen, "Or paste a connection URL" (connections.parseUrl fills the form; a password in it is asked for, not
// stored, unless the user chooses to), the other apps to import from, and the two shortcuts (New connection is also a
// button, opening a blank form). Continue is the page's one primary action.
const ctx = useShell();
const core = useCore();
const { t } = useI18n();
const ui = useConnectionsUiStore();

const drivers = shallowRef<DriverInfo[]>([]);
const url = shallowRef('');
const urlError = shallowRef<string | null>(null);
const urlId = useId();

onMounted(async () => {
  drivers.value = await core.drivers.list().catch(() => []);
});

const choose = (engine: string): void => ui.openForm({ connectionId: null, initial: { engine } });

async function paste(): Promise<void> {
  urlError.value = null;
  if (url.value.trim() === '') return;
  try {
    await openFormFromUrl(ctx, url.value);
    url.value = '';
  } catch (error) {
    urlError.value = toSuiteError(error).message;
  }
}
</script>

<template>
  <!-- self-start: as tall as its content. Stretched to the scrolling start page's height, the column would shrink the
       import panel, which clips its own rows, and its buttons would sit outside what is painted. -->
  <div
    class="mx-auto flex w-full max-w-[820px] flex-col gap-7 self-start px-6 pt-16 pb-8"
    data-testid="connections.firstRun"
  >
    <div class="flex flex-col items-start gap-3.5">
      <span
        class="border-line-strong bg-surface-3 text-text flex size-12 items-center justify-center rounded-[11px] border"
        aria-hidden="true"
      >
        <Database class="size-6" />
      </span>
      <div class="flex flex-col gap-1.5">
        <h1
          class="m-0 text-[calc(var(--suite-ui-font-size)*26/13)] font-semibold tracking-[-0.025em]"
          data-testid="connections.firstRun.title"
        >
          {{ t('connections.firstRun.title') }}
        </h1>
        <p class="text-text-2 m-0 max-w-[560px] text-[calc(var(--suite-ui-font-size)*14/13)] leading-[1.55]">
          {{ t('connections.firstRun.body') }}
        </p>
      </div>
    </div>

    <ul role="list" class="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-3">
      <li v-for="driver in drivers" :key="driver.engine" class="flex">
        <CommonButton
          variant="outline"
          class="bg-surface-1 dark:bg-surface-1 hover:bg-surface-3 dark:hover:bg-surface-3 hover:border-line-strong border-line h-auto flex-1 flex-col items-start gap-3.5 rounded-[9px] p-4 text-left font-normal"
          :data-testid="`connections.firstRun.engine.${driver.engine}`"
          @click="choose(driver.engine)"
        >
          <EngineBadge :engine="driver.engine" size="tile" />
          <span class="flex flex-col gap-0.5">
            <span class="text-text text-[calc(var(--suite-ui-font-size)*14/13)] font-semibold">{{
              driver.displayName
            }}</span>
            <span class="text-text-3 text-xs whitespace-normal">{{
              driver.defaultPort === null ? t('connections.firstRun.file') : t('connections.firstRun.network')
            }}</span>
          </span>
        </CommonButton>
      </li>
    </ul>

    <form class="flex flex-col gap-2" @submit.prevent="paste">
      <label :for="urlId" class="text-text-2 text-[calc(var(--suite-ui-font-size)*12.5/13)] font-medium">{{
        t('connections.firstRun.url')
      }}</label>
      <div class="flex gap-2.5">
        <div class="relative min-w-0 flex-1">
          <Link
            class="text-text-3 pointer-events-none absolute top-1/2 left-3 size-[15px] -translate-y-1/2"
          />
          <CommonInput
            :id="urlId"
            v-model="url"
            class="bg-surface-1 dark:bg-surface-1 h-[calc(var(--suite-row-height)+7px)] rounded-[7px] pl-9 font-mono"
            :placeholder="t('connections.firstRun.urlPlaceholder')"
            :aria-invalid="urlError !== null"
            :aria-describedby="`${urlId}-${urlError === null ? 'hint' : 'error'}`"
            autocomplete="off"
            spellcheck="false"
            data-testid="connections.firstRun.url"
          />
        </div>
        <CommonButton
          type="submit"
          class="h-[calc(var(--suite-row-height)+7px)]"
          data-testid="connections.firstRun.continue"
          >{{ t('connections.firstRun.continue') }}</CommonButton
        >
      </div>
      <p
        v-if="urlError !== null"
        :id="`${urlId}-error`"
        class="text-destructive m-0 text-xs"
        role="alert"
        data-testid="connections.firstRun.urlError"
      >
        {{ urlError }}
      </p>
      <p v-else :id="`${urlId}-hint`" class="text-text-3 m-0 text-xs">
        {{ t('connections.firstRun.urlHint') }}
      </p>
    </form>

    <ImportPanel />

    <div
      class="text-text-3 flex flex-wrap items-center gap-[18px] text-xs"
      data-testid="connections.firstRun.keys"
    >
      <CommonButton
        variant="ghost"
        :class="LINK"
        data-testid="connections.welcome.new"
        @click="ctx.commands.execute('connections.new')"
        ><ShortcutHint command-id="connections.new" />{{ t('connections.keys.newConnection') }}</CommonButton
      >
      <span class="inline-flex items-center gap-[7px]"
        ><ShortcutHint command-id="app.commandPalette" />{{ t('connections.keys.commandPalette') }}</span
      >
    </div>
  </div>
</template>

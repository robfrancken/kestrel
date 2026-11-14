<script setup lang="ts">
import { FileUp, RefreshCw } from '@lucide/vue';
import type { PluginProgress } from '@suite/contracts';
import {
  CommonAlert,
  CommonAlertDescription,
  CommonAlertTitle,
  CommonButton,
  CommonInput,
  CommonLabel,
  CommonTabs,
  CommonTabsContent,
  CommonTabsList,
  CommonTabsTrigger,
} from '@suite/ui-kit';
import { computed, onMounted, onUnmounted, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { formatDateTime } from '#app/shared/dates';
import { useSettingsStore } from '#app/shell/stores/settings';
import { useShell } from '#app/shell/use-shell';
import { useDriverActions } from '../composables/actions';
import { formatSize, matchesQuery } from '../composables/catalog';
import { useDrivers } from '../composables/drivers';
import DriverRow from './DriverRow.vue';

// Settings → Drivers (WP 5.2 plan §3.9; PLUG-1, PLUG-4, PLUG-7): where the list comes from and when it was checked,
// a problem banner that says installed drivers keep working, the installed and available drivers with search, each
// install's progress, and the registry address. The list is fetched only while this section is open.

type Tab = 'installed' | 'available';

const shell = useShell();
const { t } = useI18n();
const settings = useSettingsStore();
const drivers = useDrivers(shell.core);
const actions = useDriverActions(shell, drivers);
const loaded = shallowRef(false);

let stop: (() => void) | null = null;
onMounted(() => {
  stop = drivers.listen();
  void drivers.load('stale').finally(() => (loaded.value = true));
});
onUnmounted(() => stop?.());

const index = computed(() => drivers.index.value);
const checked = computed(() =>
  index.value?.fetchedAt
    ? t('plugins.checked', { time: formatDateTime(index.value.fetchedAt) })
    : t('plugins.neverChecked'),
);
const problem = computed(() => {
  const found = index.value?.problem;
  if (!found) return null;
  if (found.reason !== 'expired') return t(`plugins.problem.reason.${found.reason}`);
  return index.value?.expiresAt
    ? t('plugins.problem.reason.expired', { date: formatDateTime(index.value.expiresAt) })
    : t('plugins.problem.reason.expiredUnknown');
});

const query = shallowRef('');
const shown = computed(() => drivers.rows.value.filter((row) => matchesQuery(row, query.value)));
const lists = computed<Record<Tab, typeof shown.value>>(() => ({
  installed: shown.value.filter((row) => row.installed !== null),
  available: shown.value.filter((row) => row.listing !== null),
}));
const updates = computed(
  () => drivers.installed.value.filter((p) => p.status === 'ready' && p.update !== null).length,
);
const chosen = shallowRef<Tab | null>(null);
const tab = computed<Tab>(
  () => chosen.value ?? (drivers.installed.value.length > 0 ? 'installed' : 'available'),
);
const emptyText = (which: Tab): string =>
  query.value.trim()
    ? t('plugins.empty.search', { query: query.value.trim() })
    : which === 'available' && drivers.error.value
      ? t('plugins.empty.unavailable')
      : t(`plugins.empty.${which}`);

// Progress: what each install is doing, or how it ended.
const nameOf = (report: PluginProgress): string => {
  const row = drivers.rows.value.find((r) => r.id === report.id);
  return `${row?.name ?? report.id ?? ''} ${report.version ?? ''}`.trim();
};
function stateOf(report: PluginProgress): string {
  if (report.state === 'done') return t('plugins.progress.done');
  if (report.state === 'cancelled') return t('plugins.progress.cancelled');
  if (report.state === 'failed')
    return t('plugins.progress.failed', {
      problem: report.problem ? t(`plugins.progress.problem.${report.problem}`) : (report.detail ?? ''),
    });
  return t(`plugins.progress.step.${report.step}`);
}
const showsBytes = (report: PluginProgress): boolean =>
  report.state === 'running' && report.step === 'download' && report.total > 0;

// The registry address (`plugins.registryUrl`): saved when the field changes; the core's refusal shows under it.
const registryUrl = shallowRef(settings.settings['plugins.registryUrl']);
const registryError = shallowRef<string | null>(null);
watch(
  () => settings.settings['plugins.registryUrl'],
  (value) => (registryUrl.value = value),
);
async function saveRegistryUrl(): Promise<void> {
  const value = registryUrl.value.trim();
  if (value === settings.settings['plugins.registryUrl']) return;
  try {
    await settings.set('plugins.registryUrl', value);
    registryError.value = null;
  } catch (cause) {
    registryError.value = cause instanceof Error ? cause.message : String(cause);
  }
}
</script>

<template>
  <div class="flex flex-col gap-6" data-testid="plugins.section">
    <section class="flex flex-col gap-2">
      <p v-if="index" class="text-text-2 text-sm" data-testid="plugins.intro">
        {{ t('plugins.intro', { host: index.source }) }}
      </p>
      <p class="text-text-2 text-xs" data-testid="plugins.checked">{{ checked }}</p>
      <div class="flex flex-wrap items-center gap-2">
        <CommonButton
          variant="outline"
          :disabled="drivers.checking.value"
          data-testid="plugins.checkNow"
          @click="drivers.load('always')"
        >
          <RefreshCw />{{ drivers.checking.value ? t('plugins.checking') : t('plugins.checkNow') }}
        </CommonButton>
        <CommonButton variant="outline" data-testid="plugins.installFile" @click="actions.installFile()">
          <FileUp />{{ t('plugins.file.install') }}
        </CommonButton>
      </div>
    </section>

    <ErrorBlock v-if="drivers.error.value" :error="drivers.error.value" :title="t('plugins.loadFailed')" />

    <CommonAlert v-if="problem" variant="destructive" data-testid="plugins.problem">
      <CommonAlertTitle>{{ t('plugins.problem.title') }}</CommonAlertTitle>
      <CommonAlertDescription>{{ problem }} {{ t('plugins.problem.keepWorking') }}</CommonAlertDescription>
    </CommonAlert>

    <p v-if="actions.declined.value" role="status" class="text-sm" data-testid="plugins.declined">
      {{ t('plugins.declined') }}
    </p>

    <ul v-if="drivers.progress.value.length > 0" class="flex flex-col gap-2" data-testid="plugins.progress">
      <li
        v-for="report in drivers.progress.value"
        :key="report.installId"
        class="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm"
        :data-state="report.state"
        :data-testid="`plugins.progress.${report.installId}`"
      >
        <span class="font-medium" translate="no">{{ nameOf(report) }}</span>
        <span role="status" :data-testid="`plugins.progress.${report.installId}.state`">{{
          stateOf(report)
        }}</span>
        <span v-if="showsBytes(report)" class="text-text-2 text-xs">{{
          t('plugins.progress.bytes', {
            received: formatSize(report.received),
            total: formatSize(report.total),
          })
        }}</span>
        <span v-if="report.state === 'failed' && report.detail" class="text-text-2 text-xs">{{
          report.detail
        }}</span>
        <CommonButton
          v-if="report.state === 'running' && report.step !== 'place'"
          size="sm"
          variant="ghost"
          :data-testid="`plugins.progress.${report.installId}.cancel`"
          @click="actions.cancel(report.installId)"
          >{{ t('plugins.progress.cancel') }}</CommonButton
        >
      </li>
    </ul>

    <CommonInput
      :model-value="query"
      type="search"
      :placeholder="t('plugins.search')"
      :aria-label="t('plugins.search')"
      data-testid="plugins.search"
      @update:model-value="query = String($event)"
    />

    <CommonTabs
      v-if="loaded"
      :model-value="tab"
      class="flex flex-col gap-2"
      data-testid="plugins.tabs"
      @update:model-value="chosen = $event as Tab"
    >
      <CommonTabsList variant="segmented" :aria-label="t('plugins.tab.label')">
        <CommonTabsTrigger value="installed" data-testid="plugins.tab.installed">{{
          updates > 0
            ? t('plugins.tab.installedUpdates', { count: updates }, updates)
            : t('plugins.tab.installed')
        }}</CommonTabsTrigger>
        <CommonTabsTrigger value="available" data-testid="plugins.tab.available">{{
          t('plugins.tab.available')
        }}</CommonTabsTrigger>
      </CommonTabsList>
      <CommonTabsContent v-for="which in ['installed', 'available'] as const" :key="which" :value="which">
        <ul
          v-if="lists[which].length > 0"
          class="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-3 p-0"
        >
          <DriverRow v-for="row in lists[which]" :key="row.id" :row="row" :actions="actions" />
        </ul>
        <p v-else class="text-text-2 flex items-center gap-2 py-3 text-sm" data-testid="plugins.empty">
          {{ emptyText(which) }}
          <CommonButton
            v-if="query.trim()"
            size="xs"
            variant="outline"
            data-testid="plugins.empty.clearSearch"
            @click="query = ''"
            >{{ t('plugins.empty.clearSearch') }}</CommonButton
          >
        </p>
      </CommonTabsContent>
    </CommonTabs>

    <div class="flex flex-col gap-1" data-setting-key="plugins.registryUrl">
      <CommonLabel for="plugins-registry-url">{{ t('plugins.registryUrl.label') }}</CommonLabel>
      <CommonInput
        id="plugins-registry-url"
        :model-value="registryUrl"
        type="url"
        translate="no"
        aria-describedby="plugins-registry-url-note"
        data-testid="plugins.registryUrl"
        @update:model-value="registryUrl = String($event)"
        @change="saveRegistryUrl"
      />
      <p id="plugins-registry-url-note" class="text-text-2 text-xs">{{ t('plugins.registryUrl.note') }}</p>
      <p
        v-if="registryError"
        role="alert"
        class="text-danger text-xs"
        data-testid="plugins.registryUrl.error"
      >
        {{ registryError }}
      </p>
    </div>
  </div>
</template>

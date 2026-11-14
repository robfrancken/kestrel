<script setup lang="ts">
import {
  MONITOR_FEED_HOSTS,
  toSuiteError,
  type MonitorFeed,
  type MonitorFeedsStatus,
  type Settings,
  type SuiteError,
} from '@suite/contracts';
import {
  CommonButton,
  CommonCard,
  CommonMoreFold,
  CommonSegmented,
  CommonSettingRow,
  CommonSwitch,
} from '@suite/ui-kit';
import { computed, onMounted, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { ago } from '#app/applets/monitor/shared/look';
import { errorText } from '#app/shared/error-text';
import { useNow } from '#app/shell/components/home/age';
import { useSettingsStore } from '#app/shell/stores/settings';
import { useShell } from '#app/shell/use-shell';

// Settings → {applet.monitor} → Vulnerability data (monitor applet design §4.15, §5.4; MON-20): the two data feeds,
// each a switch that names its host and exactly what it sends, with when it last refreshed and Refresh now. Both are
// this computer's own (they don't sync), off by default. Under More: offline matching, which downloads OSV's data and
// sends nothing about the packages, and which findings alert (OS packages only when the server can install the fix;
// dev dependencies only when asked).
const { t } = useI18n();
const ctx = useShell();
const settings = useSettingsStore();
const now = useNow();
const tr = (key: string, params?: Record<string, unknown>, plural?: number): string =>
  ctx.i18n.t(key, params, plural);

type FeedKey = 'monitor.vulnerabilityData' | 'monitor.endOfLifeData';
const FEEDS: { feed: MonitorFeed; key: FeedKey }[] = [
  { feed: 'osv', key: 'monitor.vulnerabilityData' },
  { feed: 'endOfLife', key: 'monitor.endOfLifeData' },
];
const SOURCES = ['api', 'offline'] as const satisfies readonly Settings['monitor.vulns.source'][];
type FlagKey = 'monitor.vulns.osFixableOnly' | 'monitor.vulns.alertDev';
const FLAGS: FlagKey[] = ['monitor.vulns.osFixableOnly', 'monitor.vulns.alertDev'];

const status = shallowRef<MonitorFeedsStatus | null>(null);
const refreshing = shallowRef<MonitorFeed | null>(null);
const failure = shallowRef<{ feed: MonitorFeed; error: SuiteError } | null>(null);
const source = computed(() => settings.settings['monitor.vulns.source']);

async function read(): Promise<void> {
  status.value = await ctx.core.monitor.feeds.status({}).catch(() => null);
}
onMounted(() => void read());
watch(
  () => [settings.settings['monitor.vulnerabilityData'], settings.settings['monitor.endOfLifeData']],
  () => void read(),
);

/** The host a feed reaches: OSV's dumps instead of its API in offline mode. */
const hostOf = (feed: MonitorFeed): string =>
  feed === 'osv' && source.value === 'offline' ? MONITOR_FEED_HOSTS.osvDumps : MONITOR_FEED_HOSTS[feed];
function lastRefresh(feed: MonitorFeed): string {
  const at = status.value?.[feed].lastRefreshAt ?? null;
  return at === null
    ? t('monitor.settings.feeds.never')
    : t('monitor.settings.feeds.last', { ago: ago(at, now.value, tr) });
}
async function refresh(feed: MonitorFeed): Promise<void> {
  refreshing.value = feed;
  failure.value = null;
  try {
    await ctx.core.monitor.feeds.refresh({ feed });
  } catch (error) {
    failure.value = { feed, error: toSuiteError(error) };
  } finally {
    refreshing.value = null;
    await read();
  }
}
</script>

<template>
  <CommonCard class="gap-0 px-4 py-1" data-testid="monitor.settings.vulns">
    <CommonSettingRow
      v-for="{ feed, key } in FEEDS"
      :key="key"
      :label="t(`settings.setting.${key}.label`)"
      :help="t(`monitor.settings.feeds.${feed}.sends`, { host: hostOf(feed) })"
      :data-setting-key="key"
    >
      <template #default="{ labelId, describedBy }">
        <div class="flex flex-col items-end gap-1.5">
          <CommonSwitch
            :model-value="settings.settings[key]"
            :aria-labelledby="labelId"
            :aria-describedby="describedBy"
            :data-testid="`monitor.settings.${key}`"
            @update:model-value="(on: boolean) => void settings.set(key, on)"
          />
          <span class="text-text-3 text-xs" :data-testid="`monitor.settings.feeds.${feed}.last`">{{
            lastRefresh(feed)
          }}</span>
          <CommonButton
            variant="ghost"
            size="sm"
            :disabled="!settings.settings[key] || refreshing !== null"
            :data-testid="`monitor.settings.feeds.${feed}.refresh`"
            @click="refresh(feed)"
            >{{ t('monitor.settings.feeds.refresh') }}</CommonButton
          >
          <p
            v-if="failure?.feed === feed"
            role="alert"
            class="text-danger m-0 text-xs"
            :data-testid="`monitor.settings.feeds.${feed}.error`"
          >
            {{ errorText(failure.error, ctx.i18n) }}
          </p>
        </div>
      </template>
    </CommonSettingRow>
    <p class="text-text-3 m-0 py-2 text-xs">{{ t('monitor.settings.feeds.local') }}</p>
    <CommonMoreFold
      :label="t('monitor.settings.feeds.more')"
      class="py-3"
      data-testid="monitor.settings.vulns.more"
    >
      <CommonSettingRow
        :label="t('settings.setting.monitor.vulns.source.label')"
        :help="t('monitor.settings.feeds.source', { host: MONITOR_FEED_HOSTS.osvDumps })"
        data-setting-key="monitor.vulns.source"
      >
        <template #default="{ labelId, describedBy }">
          <CommonSegmented
            :model-value="source"
            :options="
              SOURCES.map((value) => ({ value, label: t(`monitor.settings.feeds.sourceOption.${value}`) }))
            "
            :aria-labelledby="labelId"
            :aria-describedby="describedBy"
            data-testid="monitor.settings.monitor.vulns.source"
            @update:model-value="
              (value: string) =>
                void settings.set('monitor.vulns.source', value as Settings['monitor.vulns.source'])
            "
          />
        </template>
      </CommonSettingRow>
      <CommonSettingRow
        v-for="key in FLAGS"
        :key="key"
        :label="t(`settings.setting.${key}.label`)"
        :help="t(`settings.setting.${key}.description`)"
        :data-setting-key="key"
      >
        <template #default="{ labelId, describedBy }">
          <CommonSwitch
            :model-value="settings.settings[key]"
            :aria-labelledby="labelId"
            :aria-describedby="describedBy"
            :data-testid="`monitor.settings.${key}`"
            @update:model-value="(on: boolean) => void settings.set(key, on)"
          />
        </template>
      </CommonSettingRow>
    </CommonMoreFold>
  </CommonCard>
</template>

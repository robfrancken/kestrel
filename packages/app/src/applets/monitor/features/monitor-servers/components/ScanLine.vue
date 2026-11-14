<script setup lang="ts">
import { RefreshCw } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { ago } from '#app/applets/monitor/shared/look';
import { useNow } from '#app/shell/components/home/age';
import { useShell } from '#app/shell/use-shell';
import { useMonitorSecurityStore } from '../stores/security';

// The scan's state (monitor applet design §4.6, MON-23), from monitor.scan.changed: the step a running scan is at, or
// when the last one ended with how many packages it read, and how old the vulnerability data is. Scan now starts one.
const { t } = useI18n();
const ctx = useShell();
const store = useMonitorSecurityStore();
const now = useNow();
const tr = (key: string, params?: Record<string, unknown>, plural?: number): string =>
  ctx.i18n.t(key, params, plural);

const line = computed((): string => {
  const scan = store.scan;
  if (scan === null) return t('monitor.security.scan.never');
  if (scan.state === 'running')
    return t('monitor.security.scan.running', {
      step: t(`monitor.security.step.${scan.step ?? 'inventory'}`),
    });
  const at = ago(scan.finishedAt ?? scan.startedAt, now.value, tr);
  if (scan.state !== 'done') return t(`monitor.security.scan.${scan.state}`, { ago: at });
  const parts = [t('monitor.security.scan.done', { ago: at, count: scan.packages }, scan.packages)];
  if (scan.private > 0) parts.push(t('monitor.security.scan.private', { count: scan.private }, scan.private));
  return parts.join(' · ');
});
const scan = (): void => void store.scanNow().catch(() => undefined);
const data = computed((): string | null => {
  const osv = store.feeds?.osv;
  if (!osv?.enabled) return null;
  return osv.lastRefreshAt
    ? t('monitor.security.scan.data', { ago: ago(osv.lastRefreshAt, now.value, tr) })
    : t('monitor.security.scan.dataNever');
});
</script>

<template>
  <div class="flex flex-wrap items-center justify-between gap-3">
    <p class="text-text-2 m-0 text-sm" role="status" data-testid="monitor.security.scan">
      {{ data ? `${line} · ${data}` : line }}
    </p>
    <CommonButton
      variant="secondary"
      size="sm"
      :disabled="store.scanning"
      data-testid="monitor.security.scanNow"
      @click="scan"
      ><RefreshCw
        aria-hidden="true"
        :class="{ 'animate-spin motion-reduce:animate-none': store.scanning }"
      />{{ t('monitor.security.scan.now') }}</CommonButton
    >
  </div>
</template>

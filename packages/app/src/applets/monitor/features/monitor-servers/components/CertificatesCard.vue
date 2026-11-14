<script setup lang="ts">
import type { MonitorCertificate, MonitorCertificates } from '@suite/contracts';
import { CommonBadge, CommonChip, CommonListCard, type CommonStatusTone } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { ago } from '#app/applets/monitor/shared/look';
import { useNow } from '#app/shell/components/home/age';
import { useShell } from '#app/shell/use-shell';

// The certificates nginx serves (monitor applet design §4.8, §5.3; MON-27), read on the server against its own nginx:
// plain rows with the name, who issued it, the names it covers, when it expires as a badge (danger within 3 days, warn
// within 14, the rule's thresholds), and whether the renewal timer last worked. The issuer is the certificate's own
// text, shown as text.
defineProps<{ certificates: MonitorCertificates | null }>();
const { t } = useI18n();
const ctx = useShell();
const now = useNow();
const tr = (key: string, params?: Record<string, unknown>, plural?: number): string =>
  ctx.i18n.t(key, params, plural);

const DAY = 86_400_000;
const DATE = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const NAMES_SHOWN = 3;

function expiry(cert: MonitorCertificate): { text: string; tone: CommonStatusTone } | null {
  if (cert.expiresAt === null) return null;
  const days = Math.floor((Date.parse(cert.expiresAt) - now.value.getTime()) / DAY);
  if (days < 0) return { text: t('monitor.certs.expired'), tone: 'danger' };
  if (days <= 14)
    return {
      text: t('monitor.certs.expiresIn', { count: days }, days),
      tone: days <= 3 ? 'danger' : 'warning',
    };
  return {
    text: t('monitor.certs.expiresOn', { date: DATE.format(new Date(cert.expiresAt)) }),
    tone: 'neutral',
  };
}
function renewal(cert: MonitorCertificate): string {
  const { timer, lastRunAt, ok } = cert.renewal;
  if (timer === null) return t('monitor.certs.renewal.none');
  if (lastRunAt === null) return t('monitor.certs.renewal.never', { timer });
  return t(ok === false ? 'monitor.certs.renewal.failed' : 'monitor.certs.renewal.ok', {
    timer,
    ago: ago(lastRunAt, now.value, tr),
  });
}
</script>

<template>
  <CommonListCard
    :title="t('monitor.certs.title')"
    :count="certificates?.certificates.length ?? 0"
    data-testid="monitor.certs"
  >
    <p
      v-if="!certificates || certificates.certificates.length === 0"
      class="text-text-2 m-0 px-3 py-2.5 text-sm"
      data-testid="monitor.certs.none"
    >
      {{ t(certificates?.checkedAt ? 'monitor.certs.none' : 'monitor.certs.notRead') }}
    </p>
    <ul v-else role="list" class="m-0 flex list-none flex-col p-0">
      <li
        v-for="cert in certificates.certificates"
        :key="cert.serverName"
        class="border-line-faint flex flex-wrap items-center gap-x-3 gap-y-1 border-t px-3 py-2.5 text-sm first:border-t-0"
        :data-testid="`monitor.certs.row.${cert.serverName}`"
      >
        <span class="flex min-w-48 flex-1 flex-col gap-1">
          <span class="text-text font-mono font-medium" translate="no">{{ cert.serverName }}</span>
          <span v-if="cert.error" class="text-warning text-xs">{{
            t(`monitor.certs.error.${cert.error}`)
          }}</span>
          <template v-else>
            <span v-if="cert.issuer" class="text-text-3 text-xs" translate="no">{{
              t('monitor.certs.issuer', { issuer: cert.issuer })
            }}</span>
            <span class="flex flex-wrap gap-1.5">
              <CommonChip v-for="name in cert.names.slice(0, NAMES_SHOWN)" :key="name" mono translate="no">{{
                name
              }}</CommonChip>
              <span v-if="cert.names.length > NAMES_SHOWN" class="text-text-3 text-xs">{{
                t('monitor.certs.moreNames', { count: cert.names.length - NAMES_SHOWN })
              }}</span>
            </span>
            <span class="text-text-3 text-xs">{{ renewal(cert) }}</span>
          </template>
        </span>
        <CommonBadge v-if="expiry(cert)" :tone="expiry(cert)!.tone">{{ expiry(cert)!.text }}</CommonBadge>
      </li>
    </ul>
  </CommonListCard>
</template>

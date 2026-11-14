<script setup lang="ts">
import type { MonitorVulnFinding } from '@suite/contracts';
import { CommonBadge, CommonChip, CommonListCard, CommonMoreFold } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { vulnTone } from '#app/applets/monitor/shared/look';
import { fixChip } from '../composables/vulns';

// The vulnerability findings (monitor applet design §5.3 Security): a row per package with its version, the CVE (and how
// many more ids name it), the layer, how the fix arrives, and a severity badge; a row opens the finding's sheet. The
// open ones list first, most severe first, as the core sorts them; the ignored and the fixed (kept 90 days) fold under.
// OSV's text is shown as text.
const props = defineProps<{ findings: readonly MonitorVulnFinding[] }>();
const emit = defineEmits<{ open: [findingId: string] }>();
const { t } = useI18n();

const open = computed(() => props.findings.filter((f) => f.status === 'open'));
const ignored = computed(() => props.findings.filter((f) => f.status === 'ignored'));
const fixed = computed(() => props.findings.filter((f) => f.status === 'fixed'));
const DATE = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
const fixText = (finding: MonitorVulnFinding): string => {
  const chip = fixChip(finding);
  return t(`monitor.vulns.fix.${chip.key}`, { version: chip.version });
};
</script>

<template>
  <CommonListCard :title="t('monitor.vulns.title')" :count="open.length" data-testid="monitor.vulns">
    <p v-if="open.length === 0" class="text-text-2 m-0 px-3 py-2.5 text-sm" data-testid="monitor.vulns.none">
      {{ t('monitor.vulns.none') }}
    </p>
    <ul v-else role="list" class="m-0 flex list-none flex-col p-0">
      <li
        v-for="finding in open"
        :key="finding.findingId"
        class="border-line-faint border-t first:border-t-0"
      >
        <button
          type="button"
          class="hover:bg-accent-soft focus-visible:ring-ring/50 flex w-full flex-wrap items-center gap-x-3 gap-y-1.5 rounded-[10px] px-3 py-2.5 text-left text-sm outline-none focus-visible:ring-3"
          :data-testid="`monitor.vulns.row.${finding.findingId}`"
          @click="emit('open', finding.findingId)"
        >
          <span class="flex min-w-40 flex-1 flex-col gap-1.5">
            <span class="flex items-center gap-2">
              <span class="text-text font-mono font-medium" translate="no">{{ finding.package.name }}</span>
              <CommonChip mono translate="no">{{ finding.package.version }}</CommonChip>
            </span>
            <span class="flex flex-wrap items-center gap-1.5">
              <CommonChip mono translate="no">{{ finding.primaryId }}</CommonChip>
              <span v-if="finding.aliases.length > 0" class="text-text-3 text-xs">{{
                t('monitor.vulns.more', { count: finding.aliases.length })
              }}</span>
              <CommonChip>{{ t(`monitor.vulns.scope.${finding.scope}`) }}</CommonChip>
              <span class="text-text-2 text-xs">{{ fixText(finding) }}</span>
            </span>
          </span>
          <CommonBadge
            :tone="vulnTone(finding.severity)"
            :data-testid="`monitor.vulns.row.${finding.findingId}.severity`"
            >{{ t(`monitor.severity.${finding.severity}`) }}</CommonBadge
          >
        </button>
      </li>
    </ul>
    <div v-if="ignored.length > 0 || fixed.length > 0" class="flex flex-col gap-2 px-3 pt-2">
      <CommonMoreFold
        v-if="ignored.length > 0"
        :label="t('monitor.vulns.ignoredCount', { count: ignored.length })"
        data-testid="monitor.vulns.ignored"
      >
        <ul role="list" class="m-0 flex list-none flex-col p-0">
          <li v-for="finding in ignored" :key="finding.findingId">
            <button
              type="button"
              class="hover:bg-accent-soft focus-visible:ring-ring/50 flex w-full items-center gap-3 rounded-[8px] px-2 py-1.5 text-left text-sm outline-none focus-visible:ring-3"
              :data-testid="`monitor.vulns.row.${finding.findingId}`"
              @click="emit('open', finding.findingId)"
            >
              <span class="text-text-2 flex-1 font-mono" translate="no">{{ finding.package.name }}</span>
              <CommonChip mono translate="no">{{ finding.primaryId }}</CommonChip>
              <CommonBadge tone="neutral">{{ t('monitor.vulns.ignoredBadge') }}</CommonBadge>
            </button>
          </li>
        </ul>
      </CommonMoreFold>
      <CommonMoreFold
        v-if="fixed.length > 0"
        :label="t('monitor.vulns.fixedCount', { count: fixed.length })"
        data-testid="monitor.vulns.fixed"
      >
        <ul role="list" class="m-0 flex list-none flex-col p-0">
          <li
            v-for="finding in fixed"
            :key="finding.findingId"
            class="flex items-center gap-3 px-2 py-1.5 text-sm"
            :data-testid="`monitor.vulns.row.${finding.findingId}`"
          >
            <span class="text-text-2 flex-1 font-mono" translate="no">{{ finding.package.name }}</span>
            <CommonChip mono translate="no">{{ finding.primaryId }}</CommonChip>
            <span v-if="finding.fixedAt" class="text-text-3 text-xs">{{
              t('monitor.vulns.fixedOn', { date: DATE.format(new Date(finding.fixedAt)) })
            }}</span>
          </li>
        </ul>
      </CommonMoreFold>
    </div>
  </CommonListCard>
</template>

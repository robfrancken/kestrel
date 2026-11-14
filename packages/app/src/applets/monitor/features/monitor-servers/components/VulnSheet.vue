<script setup lang="ts">
import type { MonitorServerDetail, MonitorVulnFinding } from '@suite/contracts';
import {
  CommonSheet,
  CommonSheetContent,
  CommonSheetDescription,
  CommonSheetHeader,
  CommonSheetTitle,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import VulnDetail from './VulnDetail.vue';

// A finding's sheet, from a row of the Security tab or the Dependencies page (monitor applet design §5.3): its id as the
// title, the package as the description, and the finding's page.
const props = defineProps<{ findings: readonly MonitorVulnFinding[]; server: MonitorServerDetail | null }>();
const findingId = defineModel<string | null>('findingId', { required: true });
const emit = defineEmits<{ changed: []; applyUpdates: [] }>();
const { t } = useI18n();
const shown = computed(() => props.findings.find((f) => f.findingId === findingId.value) ?? null);
const packageLine = computed(() =>
  shown.value ? `${shown.value.package.name} ${shown.value.package.version}` : '',
);
</script>

<template>
  <CommonSheet :open="findingId !== null" @update:open="(open: boolean) => !open && (findingId = null)">
    <CommonSheetContent
      v-if="findingId !== null"
      side="right"
      class="overflow-y-auto sm:max-w-lg"
      data-testid="monitor.vulns.sheet"
    >
      <CommonSheetHeader>
        <CommonSheetTitle translate="no">{{ shown?.primaryId ?? t('monitor.vulns.title') }}</CommonSheetTitle>
        <CommonSheetDescription v-if="shown" translate="no">{{ packageLine }}</CommonSheetDescription>
      </CommonSheetHeader>
      <div class="px-4 pb-6">
        <VulnDetail
          :finding-id="findingId"
          :server="server"
          @changed="emit('changed')"
          @apply-updates="emit('applyUpdates')"
        />
      </div>
    </CommonSheetContent>
  </CommonSheet>
</template>

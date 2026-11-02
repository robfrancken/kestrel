<script setup lang="ts">
import type { ConformanceSummary } from '@suite/contracts';
import { CommonBadge } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { conformanceOf } from '../composables/catalog';

// The conformance chip on a driver or a version (WP 5.2 plan §3.7): passed, "Fails {n} checks" in the danger tone with
// the failed groups as its title, or "Not checked".
const props = defineProps<{ summary: ConformanceSummary | null }>();
const { t } = useI18n();
const result = computed(() => conformanceOf(props.summary));
</script>

<template>
  <CommonBadge
    :variant="result.kind === 'failed' ? 'destructive' : result.kind === 'passed' ? 'secondary' : 'outline'"
    :title="result.kind === 'failed' ? result.groups.join(', ') : undefined"
  >
    {{
      result.kind === 'failed'
        ? t('plugins.conformance.failed', { count: result.count }, result.count)
        : t(`plugins.conformance.${result.kind}`)
    }}
  </CommonBadge>
</template>

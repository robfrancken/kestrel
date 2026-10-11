<script setup lang="ts">
import { TriangleAlert } from '@lucide/vue';
import { CommonBadge } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useConnectionsStore } from '../../../../../shell/stores/connections';
import { readableForeground } from '../composables/contrast';

// The status-bar environment badge (WP 2.6 item 3, SAFE-4). Filled, so its text meets WCAG AA on any colour
// (contrast.test.ts); on production it is always red and reads PRODUCTION, whatever the connection colour.
const { t } = useI18n();
const connections = useConnectionsStore();
const config = computed(() => connections.active);

const look = computed(() => {
  const c = config.value;
  if (!c) return null;
  if (c.environment === 'production' || !c.color)
    return {
      background: `var(--env-${c.environment})`,
      color: `var(--env-${c.environment}-foreground)`,
    };
  return { background: c.color, color: readableForeground(c.color) };
});
</script>

<template>
  <CommonBadge
    v-if="config && look"
    class="h-4 rounded-sm border-transparent px-1.5 text-[10px] leading-none"
    :class="config.environment === 'production' ? 'font-bold tracking-wide' : 'font-medium'"
    :style="look"
    :data-emphasis="config.environment === 'production' ? 'production' : undefined"
    :title="t('safety.environment.tooltip', { environment: t(`shell.environment.${config.environment}`) })"
    data-testid="safety.environment.badge"
  >
    <TriangleAlert v-if="config.environment === 'production'" class="size-3" aria-hidden="true" />
    {{
      config.environment === 'production'
        ? t('safety.environment.production')
        : t(`shell.environment.${config.environment}`)
    }}
  </CommonBadge>
</template>

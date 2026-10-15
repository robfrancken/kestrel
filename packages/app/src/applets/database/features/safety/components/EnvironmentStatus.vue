<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { useConnectionsStore } from '#app/shell/stores/connections';

// The status-bar environment item (WP 2.6 item 3, SAFE-4): D3's environment pill. On production it is always the red
// pill and reads PRODUCTION, whatever the connection colour; on a quiet tag the dot takes the connection's colour.
const { t } = useI18n();
const connections = useConnectionsStore();
const config = computed(() => connections.active);
const production = computed(() => config.value?.environment === 'production');
</script>

<template>
  <EnvironmentBadge
    v-if="config"
    :environment="config.environment"
    :color="config.color"
    :label="production ? t('safety.environment.production') : undefined"
    :data-emphasis="production ? 'production' : undefined"
    :title="t('safety.environment.tooltip', { environment: t(`shell.environment.${config.environment}`) })"
    data-testid="safety.environment.badge"
  />
</template>

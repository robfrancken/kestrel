<script setup lang="ts">
import type { EnvironmentTag } from '@suite/contracts';
import { CommonBadge } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

// Environment tags always carry text, never color alone (spec 03 §9); colors are the --env-* tokens (spec 03 §3).
defineProps<{ environment: EnvironmentTag }>();
const { t } = useI18n();
</script>

<template>
  <CommonBadge
    variant="outline"
    class="font-medium"
    :style="{ color: `var(--env-${environment})`, borderColor: `var(--env-${environment})` }"
    :data-testid="`shared.environmentBadge.${environment}`"
  >
    {{ t(`shell.environment.${environment}`) }}
  </CommonBadge>
</template>

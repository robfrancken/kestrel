<script setup lang="ts">
import type { EnvironmentTag } from '@suite/contracts';
import { CommonBadge } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

// Environment tags always carry text, never color alone (spec 03 §9); colors are the --env-* tokens (spec 03 §3).
// Filled, with the paired foreground token for the text: the color itself as text failed contrast (WP 3.6, A11Y-6).
defineProps<{ environment: EnvironmentTag }>();
const { t } = useI18n();
</script>

<template>
  <CommonBadge
    variant="outline"
    class="font-medium"
    :style="{
      backgroundColor: `var(--env-${environment})`,
      color: `var(--env-${environment}-foreground)`,
      borderColor: `var(--env-${environment})`,
    }"
    :data-testid="`shared.environmentBadge.${environment}`"
  >
    {{ t(`shell.environment.${environment}`) }}
  </CommonBadge>
</template>

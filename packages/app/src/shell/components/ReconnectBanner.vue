<script setup lang="ts">
import { useI18n } from 'vue-i18n';

import { useShellInternal } from '../use-shell';

const shell = useShellInternal();
const { t } = useI18n();
</script>

<template>
  <div
    v-if="shell.core.status.value !== 'ready' && shell.core.status.value !== 'connecting'"
    role="status"
    class="bg-warning-soft text-warning border-line border-b px-3 py-1 text-center text-xs"
    data-testid="shell.reconnecting"
  >
    {{
      shell.core.status.value === 'mismatch'
        ? t('shell.mismatch')
        : shell.core.status.value === 'failed'
          ? t('shell.failed')
          : t('shell.reconnecting')
    }}
  </div>
</template>

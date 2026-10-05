<script setup lang="ts">
import { useI18n } from 'vue-i18n';

import { useShellInternal } from '../use-shell';

const shell = useShellInternal();
const { t } = useI18n();
</script>

<template>
  <div
    v-if="shell.core.status.value === 'reconnecting' || shell.core.status.value === 'mismatch'"
    role="status"
    class="bg-muted text-muted-foreground border-b px-3 py-1 text-center text-xs"
    data-testid="shell.reconnecting"
  >
    {{ shell.core.status.value === 'mismatch' ? t('shell.mismatch') : t('shell.reconnecting') }}
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';

// The code applet's whole view (run-code design §6): the shell renders a later applet only through its welcome view.
const { t } = useI18n();
</script>

<template>
  <div class="flex min-h-0 flex-1" data-testid="code.workbench">
    <h1 class="sr-only">{{ t('code.fullTitle') }}</h1>
  </div>
</template>

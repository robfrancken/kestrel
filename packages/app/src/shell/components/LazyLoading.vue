<script setup lang="ts">
import { CommonLoadingRows } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

// What a page or a tab shows while its code loads (board PatLoading; the polish pass, 2026-12-24): the shape of rows,
// not a blank panel or a lone spinner, and after 3 s a line saying what it waits for.
const { t } = useI18n();
</script>

<template>
  <div class="page-panel pt-7" data-testid="shell.loading">
    <CommonLoadingRows
      :label="t('shell.loading.label')"
      :rows="4"
      :waiting-for="t('shell.loading.waiting')"
    />
  </div>
</template>

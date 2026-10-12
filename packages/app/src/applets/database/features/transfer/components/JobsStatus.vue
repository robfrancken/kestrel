<script setup lang="ts">
import { CommonButton, CommonSpinner } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { useShell } from '../../../../../shell/use-shell';
import { useJobsStore } from '../stores/jobs';

// The status bar's running-jobs count; opens the jobs panel. Shows nothing while no job runs.
const jobs = useJobsStore();
const ctx = useShell();
const { t } = useI18n();
</script>

<template>
  <CommonButton
    v-if="jobs.running.length > 0"
    size="sm"
    variant="ghost"
    class="h-6 gap-1.5 px-2 text-xs"
    data-testid="transfer.jobs.status"
    @click="ctx.panels.open('jobs')"
  >
    <CommonSpinner class="size-3" />
    {{ t('transfer.jobs.running', { count: jobs.running.length }) }}
  </CommonButton>
</template>

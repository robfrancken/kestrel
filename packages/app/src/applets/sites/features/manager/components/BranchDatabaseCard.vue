<script setup lang="ts">
import type { BranchDatabaseMode } from '@suite/contracts';
import { CommonRadioCard } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

// One database choice of Run a branch (UI-6 board "OutBranch"): the mode and one sentence, as a radio card in the
// dialog's CommonRadioCardGroup.
defineProps<{ mode: BranchDatabaseMode }>();
const { t } = useI18n();
</script>

<template>
  <CommonRadioCard :value="mode" :data-testid="`sites.branch.database.${mode}`">
    <template #title>{{ t(`sites.branch.mode.${mode}`) }}</template>
    {{ t(`sites.branch.modeHelp.${mode}`) }}
  </CommonRadioCard>
</template>

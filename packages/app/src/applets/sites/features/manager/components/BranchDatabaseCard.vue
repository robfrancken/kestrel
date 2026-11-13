<script setup lang="ts">
import type { BranchDatabaseMode } from '@suite/contracts';
import { Copy, Database, Sparkles, Square } from '@lucide/vue';
import { CommonBadge, CommonIconTile, CommonRadioCard } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

// One database choice of Run a branch (UI-6 board "OutBranch"; v2): the mode's tile, its name and one sentence, as a
// radio card in the dialog's CommonRadioCardGroup; a copy is marked Best for testing.
defineProps<{ mode: BranchDatabaseMode }>();
const { t } = useI18n();
const ICONS = { copy: Copy, seed: Sparkles, migrate: Database, empty: Square } as const;
</script>

<template>
  <CommonRadioCard :value="mode" :data-testid="`sites.branch.database.${mode}`">
    <template #title>
      <CommonIconTile :size="30" :tone="mode === 'copy' ? 'info' : 'neutral'"
        ><component :is="ICONS[mode]" aria-hidden="true"
      /></CommonIconTile>
      {{ t(`sites.branch.mode.${mode}`) }}
      <CommonBadge v-if="mode === 'copy'" tone="success" :dot="false">{{
        t('sites.branch.bestForTesting')
      }}</CommonBadge>
    </template>
    {{ t(`sites.branch.modeHelp.${mode}`) }}
  </CommonRadioCard>
</template>

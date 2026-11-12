<script setup lang="ts">
import type { BranchDatabaseMode } from '@suite/contracts';
import { CommonRadioGroupItem } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

// One database choice of Run a branch (UI-6 board "OutBranch"): a card with the radio, the mode and one sentence. It
// sits in the dialog's CommonRadioGroup; the whole card is the radio's label.
defineProps<{ mode: BranchDatabaseMode; selected: boolean }>();
const { t } = useI18n();
</script>

<template>
  <label
    :for="`sites-branch-database-${mode}`"
    class="flex cursor-pointer items-center gap-3 rounded-[10px] px-3.5 py-3"
    :class="selected ? 'bg-surface-1 ring-text ring-[1.5px]' : 'bg-surface-2'"
  >
    <CommonRadioGroupItem
      :id="`sites-branch-database-${mode}`"
      :value="mode"
      :data-testid="`sites.branch.database.${mode}`"
    />
    <span class="grid">
      <span class="text-sm font-medium">{{ t(`sites.branch.mode.${mode}`) }}</span>
      <span class="text-text-3 text-xs">{{ t(`sites.branch.modeHelp.${mode}`) }}</span>
    </span>
  </label>
</template>

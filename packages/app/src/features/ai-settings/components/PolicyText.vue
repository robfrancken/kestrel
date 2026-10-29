<script setup lang="ts">
import { useI18n } from 'vue-i18n';

// The data policy (WP 5.16 plan §3.8 items 1 and 5; approval change 5): what each action sends, where it goes, that
// SQL, errors and plans can carry values even though rows rarely go, where keys stay, and that the AI runs nothing.
// The same text in the turn-on dialog and at the foot of the section.
const { t } = useI18n();
const ITEMS = ['actions', 'provider', 'rows', 'values', 'keys', 'neverRuns'] as const;
</script>

<template>
  <ul class="flex list-disc flex-col gap-1.5 pl-5 text-sm">
    <li v-for="item in ITEMS" :key="item" :data-testid="`ai-settings.policy.${item}`">
      {{ t(`ai-settings.policy.${item}`) }}
    </li>
  </ul>
</template>

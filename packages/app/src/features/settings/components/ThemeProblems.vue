<script setup lang="ts">
import type { ThemeProblem } from '@suite/contracts';
import { useI18n } from 'vue-i18n';

// A theme's problems (theming design §4), one line each, saying when a colour was replaced by the base theme's.
withDefaults(defineProps<{ problems: ThemeProblem[]; testid?: string }>(), {
  testid: 'settings.themes.problems',
});
const { t } = useI18n();

const line = (problem: ThemeProblem): string => {
  const text = t(`settings.themes.problem.${problem.code}`, {
    key: problem.key,
    against: problem.against ?? '',
    ratio: problem.ratio ?? '',
    required: problem.required ?? '',
    line: problem.line ?? '?',
  });
  return problem.replaced ? `${text} ${t('settings.themes.problem.replaced')}` : text;
};
</script>

<template>
  <ul class="flex flex-col gap-1 text-xs" :data-testid="testid">
    <li v-for="(problem, index) in problems" :key="index" class="text-muted-foreground">
      {{ line(problem) }}
    </li>
  </ul>
</template>

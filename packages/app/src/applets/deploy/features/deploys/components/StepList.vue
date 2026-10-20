<script setup lang="ts">
import type { DeployStep } from '@suite/contracts';
import { CircleCheck, CircleDashed, CircleSlash, CircleX, LoaderCircle } from '@lucide/vue';
import { useI18n } from 'vue-i18n';

import { formatDuration, stepName } from '../composables/view';

// The run's steps (deploy applet design §4.1 "Step list"): a status icon, the built-in's name or the command line (cut,
// with a tooltip), and the duration. A list, with each state in words for assistive technology.
defineProps<{ steps: readonly DeployStep[] }>();
const { t } = useI18n();

const ICONS = {
  pending: CircleDashed,
  running: LoaderCircle,
  ok: CircleCheck,
  failed: CircleX,
  skipped: CircleSlash,
  cancelled: CircleSlash,
} as const;
const TONE = {
  pending: 'text-text-3',
  running: 'text-warning animate-spin motion-reduce:animate-none',
  ok: 'text-success',
  failed: 'text-danger',
  skipped: 'text-text-3',
  cancelled: 'text-text-3',
} as const;

function label(step: DeployStep): string {
  if (step.command !== null) return step.command;
  const name = stepName(step.id);
  return t(`deploy.step.${name.key}`, { n: name.n ?? 0 });
}
function took(step: DeployStep): string {
  const d = formatDuration(step.durationMs);
  return d === null ? '' : t('deploy.duration', d);
}
</script>

<template>
  <ol
    class="grid content-start gap-0.5 p-2"
    :aria-label="t('deploy.run.steps')"
    data-testid="deploy.run.steps"
  >
    <li
      v-for="step in steps"
      :key="step.id"
      class="grid grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-2 rounded-md px-2 py-1 text-xs"
      :class="step.state === 'failed' ? 'bg-danger-soft' : step.state === 'running' ? 'bg-surface-3' : ''"
      :data-state="step.state"
      :data-testid="`deploy.run.step.${step.id}`"
    >
      <component :is="ICONS[step.state]" class="size-3.5" :class="TONE[step.state]" aria-hidden="true" />
      <span
        class="min-w-0 truncate"
        :class="step.command === null ? 'text-text' : 'text-text-2 font-mono'"
        :title="label(step)"
      >
        {{ label(step) }}
        <span class="sr-only">{{ t(`deploy.stepState.${step.state}`) }}</span>
      </span>
      <span class="text-text-3 tabular-nums">{{ took(step) }}</span>
    </li>
  </ol>
</template>

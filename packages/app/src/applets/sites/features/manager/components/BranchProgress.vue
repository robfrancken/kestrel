<script setup lang="ts">
import type { BranchPlan, BranchPlanStep } from '@suite/contracts';
import { CircleCheck, CircleDashed, CircleSlash, CircleX, LoaderCircle, ScrollText } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { stepLabel, type RunView, type StepProgress } from '../composables/branch';
import { commandLine } from '../composables/view';

// A branch run's progress (local sites design §9.1, §11.1): each step of the applied plan with its state from
// sites.branches.progress, then how the run ended. A failed step shows its name and the core's short reason, with the
// run log one click away; the log has the tool output, which never shows here.
const props = defineProps<{ plan: BranchPlan; run: RunView }>();
const emit = defineEmits<{ showLog: [] }>();
const { t } = useI18n();

const ICONS = {
  pending: CircleDashed,
  running: LoaderCircle,
  done: CircleCheck,
  failed: CircleX,
  skipped: CircleSlash,
  cancelled: CircleSlash,
} as const satisfies Record<StepProgress, unknown>;
const TONE: Record<StepProgress, string> = {
  pending: 'text-text-3',
  running: 'text-warning animate-spin motion-reduce:animate-none',
  done: 'text-success',
  failed: 'text-danger',
  skipped: 'text-text-3',
  cancelled: 'text-text-3',
};

function title(step: Pick<BranchPlanStep, 'id' | 'title'>): string {
  const label = stepLabel(step.id, props.plan.kind);
  return label === null ? step.title : t(`sites.branch.step.${label.key}`, { n: label.n ?? 0 });
}

/** The step a run ended at, by its label. */
const endedAt = computed(() => {
  const id =
    props.run.failed?.step ?? Object.keys(props.run.steps).find((k) => props.run.steps[k] === 'cancelled');
  const step = props.plan.steps.find((s) => s.id === id);
  return step ? title(step) : (id ?? '');
});

const outcome = computed(() => {
  switch (props.run.outcome) {
    case null:
      return t(`sites.branch.outcome.running.${props.plan.kind}`);
    case 'ok':
      return t(`sites.branch.outcome.ok.${props.plan.kind}`, { name: props.plan.site.name });
    case 'failed':
      return t('sites.branch.outcome.failed', { step: endedAt.value });
    default:
      return t('sites.branch.outcome.cancelled', { step: endedAt.value });
  }
});
const tone = computed(() =>
  props.run.outcome === 'failed'
    ? 'text-danger'
    : props.run.outcome === 'ok'
      ? 'text-success'
      : 'text-text-2',
);
</script>

<template>
  <div class="grid min-w-0 gap-3" data-testid="sites.branch.progress">
    <ol class="grid content-start gap-0.5" :aria-label="t('sites.branch.progressLabel')">
      <li
        v-for="step in plan.steps"
        :key="step.id"
        class="grid grid-cols-[1rem_minmax(0,1fr)] items-start gap-2 rounded-md px-2 py-1 text-xs"
        :class="
          run.steps[step.id] === 'failed'
            ? 'bg-danger-soft'
            : run.steps[step.id] === 'running'
              ? 'bg-surface-3'
              : ''
        "
        :data-state="run.steps[step.id] ?? 'pending'"
        :data-testid="`sites.branch.progress.${step.id}`"
      >
        <component
          :is="ICONS[run.steps[step.id] ?? 'pending']"
          class="mt-px size-3.5"
          :class="TONE[run.steps[step.id] ?? 'pending']"
          aria-hidden="true"
        />
        <span class="grid min-w-0 gap-0.5">
          <span class="text-text min-w-0 truncate">
            {{ title(step) }}
            <span class="sr-only">{{ t(`sites.branch.state.${run.steps[step.id] ?? 'pending'}`) }}</span>
          </span>
          <code v-if="step.argv" class="text-text-3 min-w-0 truncate font-mono">{{
            commandLine(step.argv, null)
          }}</code>
        </span>
      </li>
    </ol>
    <div class="grid gap-1" role="status">
      <p class="text-sm" :class="tone" data-testid="sites.branch.outcome">{{ outcome }}</p>
      <p
        v-if="run.failed?.detail"
        class="text-text-2 text-xs break-words whitespace-pre-wrap"
        data-testid="sites.branch.failure"
      >
        {{ run.failed.detail }}
      </p>
    </div>
    <div v-if="plan.kind !== 'remove' || run.outcome !== 'ok'">
      <CommonButton size="sm" variant="outline" data-testid="sites.branch.log" @click="emit('showLog')">
        <ScrollText class="size-3.5" aria-hidden="true" />
        {{ t('sites.branch.showLog') }}
      </CommonButton>
    </div>
  </div>
</template>

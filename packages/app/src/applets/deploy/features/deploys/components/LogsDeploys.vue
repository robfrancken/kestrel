<script setup lang="ts">
import type { DeployRun, DeployRunSummary, DeployStep, DeployTarget } from '@suite/contracts';
import { Check, X } from '@lucide/vue';
import {
  CommonButton,
  CommonCard,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatDateTime } from '#app/shared/dates';
import { useShell } from '#app/shell/use-shell';
import { tryCore } from '../composables/context';
import { formatDuration, isFinal, stepLabel } from '../composables/view';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';

// The Logs tab's Deploys view (UI design pass v2, board OrbLogs): this computer's recent deploys of the environment
// (deploy.runs.list), the newest picked, and the picked one's steps as a card (a tick or cross in its colour, its
// name, when it started and how long it took in grey, Skipped greyed; calm-UI pass 11: no tiles or chips), the failed step tinted with the first line it printed. Only a finished
// run is read (deploy.runs.get re-attaches a detached one, which only opening the run does); one still going offers Open. The step lines and the
// failed tail are the Server's own text: text nodes, never HTML.
const props = defineProps<{ target: DeployTarget }>();
const { t } = useI18n();
const ctx = useShell();
const store = useTargetsStore();
const ui = useDeployUiStore();

const runs = shallowRef<DeployRunSummary[]>([]);
const loaded = shallowRef(false);
const pickedId = shallowRef<string | null>(null);
const run = shallowRef<DeployRun | null>(null);
const picked = computed(() => runs.value.find((each) => each.deployId === pickedId.value) ?? null);

async function load(): Promise<void> {
  const projectId = store.projectId;
  if (projectId === null) return;
  const page = await tryCore('deploy.error.loadRuns', () =>
    ctx.core.deploy.runs.list({ projectId, environmentKey: props.target.environmentKey }),
  );
  loaded.value = true;
  if (!page) return;
  runs.value = page.runs;
  if (!page.runs.some((each) => each.deployId === pickedId.value))
    pickedId.value = page.runs[0]?.deployId ?? null;
}
void load();

watch(
  picked,
  async (summary) => {
    run.value = null;
    if (summary === null || !isFinal(summary.state)) return;
    const read = await tryCore('deploy.error.loadRuns', () =>
      ctx.core.deploy.runs.get({ deployId: summary.deployId }),
    );
    if (read && pickedId.value === summary.deployId) run.value = read;
  },
  { immediate: true },
);

/** A step's start as the time of day. */
const clock = (iso: string | null): string => (iso === null ? '' : new Date(iso).toLocaleTimeString());
function took(step: DeployStep): string {
  const d = formatDuration(step.durationMs);
  return d === null ? '' : t('deploy.duration', d);
}
const optionText = (each: DeployRunSummary): string =>
  `${formatDateTime(each.startedAt)} · ${t(`deploy.state.${each.state}`)}`;
const label = (step: DeployStep): string => stepLabel(step, t);
/** The failed step's first line of output. */
const firstLine = computed(
  () => run.value?.failedTail?.split('\n').find((line) => line.trim() !== '') ?? null,
);
</script>

<template>
  <div class="grid gap-4" data-testid="deploy.logs.deploys">
    <p v-if="loaded && runs.length === 0" class="text-text-3 text-sm" data-testid="deploy.logs.deploys.none">
      {{ t('deploy.logs.deploysNone') }}
    </p>
    <template v-else-if="picked">
      <div class="flex flex-wrap items-center gap-2">
        <CommonLabel for="deploy-logs-run" class="sr-only">{{ t('deploy.logs.deployPick') }}</CommonLabel>
        <CommonNativeSelect
          id="deploy-logs-run"
          v-model="pickedId"
          class="h-8 text-xs"
          data-testid="deploy.logs.deploys.pick"
        >
          <CommonNativeSelectOption v-for="each in runs" :key="each.deployId" :value="each.deployId">{{
            optionText(each)
          }}</CommonNativeSelectOption>
        </CommonNativeSelect>
        <CommonButton
          size="sm"
          variant="ghost"
          class="ml-auto"
          data-testid="deploy.logs.deploys.open"
          @click="ui.openRun(picked.deployId, picked.environmentKey)"
          >{{ t('deploy.logs.openRun') }}</CommonButton
        >
      </div>
      <p v-if="!isFinal(picked.state)" class="text-text-2 text-sm" data-testid="deploy.logs.deploys.going">
        {{ t('deploy.logs.stillGoing') }}
      </p>
      <CommonCard v-else-if="run" class="px-2 py-2">
        <ol class="grid gap-0.5" :aria-label="t('deploy.run.steps')" data-testid="deploy.logs.deploys.steps">
          <li
            v-for="step in run.steps"
            :key="step.id"
            class="grid gap-2 rounded-[10px] px-2.5 py-2 text-sm"
            :class="step.state === 'failed' ? 'bg-danger-soft' : ''"
            :data-state="step.state"
            :data-testid="`deploy.logs.deploys.step.${step.id}`"
          >
            <span class="flex items-center gap-3">
              <span
                class="grid size-[22px] shrink-0 place-items-center"
                :class="{ 'text-success': step.state === 'ok', 'text-danger': step.state === 'failed' }"
                aria-hidden="true"
              >
                <Check v-if="step.state === 'ok'" class="size-4" />
                <X v-else-if="step.state === 'failed'" class="size-4" />
                <span v-else class="border-line size-3 rounded-full border-[1.5px]" />
              </span>
              <span
                class="min-w-0 flex-1 truncate"
                :class="[
                  step.command === null ? 'font-medium' : 'font-mono text-xs',
                  step.state === 'skipped' || step.state === 'pending' ? 'text-text-3' : 'text-text',
                ]"
                :title="label(step)"
                >{{ label(step)
                }}<span class="sr-only"> {{ t(`deploy.stepState.${step.state}`) }}</span></span
              >
              <span v-if="step.state === 'skipped'" class="text-text-3 text-xs">{{
                t('deploy.run.skipped')
              }}</span>
              <span v-else class="text-text-3 font-mono text-xs tabular-nums">{{
                clock(step.startedAt)
              }}</span>
              <span v-if="took(step)" class="text-text-3 text-xs tabular-nums">{{ took(step) }}</span>
            </span>
            <span
              v-if="step.state === 'failed' && firstLine"
              class="bg-surface-1 text-danger border-danger/30 ml-[34px] rounded-[8px] border px-3 py-2 font-mono text-xs break-words"
              v-text="firstLine"
            />
          </li>
        </ol>
      </CommonCard>
    </template>
  </div>
</template>

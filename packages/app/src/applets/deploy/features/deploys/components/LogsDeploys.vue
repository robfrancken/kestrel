<script setup lang="ts">
import type { DeployRun, DeployRunSummary, DeployStep, DeployTarget } from '@suite/contracts';
import { Check, X } from '@lucide/vue';
import { CommonButton, CommonLabel, CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatDateTime } from '#app/shared/dates';
import { useShell } from '#app/shell/use-shell';
import { tryCore } from '../composables/context';
import { isFinal, stepLabel } from '../composables/view';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';

// The Logs tab's Deploys view (UI design pass, board OrbLogs): this computer's recent deploys of the environment
// (deploy.runs.list), the newest picked, and the picked one's steps as lines (when each started, its name, ✓ or ✗),
// the failed step tinted with the first line of what it printed. Only a finished run is read (deploy.runs.get
// re-attaches a detached one, which only opening the run does); one still going offers Open. The step lines and the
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

const time = (iso: string | null): string => (iso === null ? '' : formatDateTime(iso));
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
      <ol
        v-else-if="run"
        class="bg-surface-2 grid gap-0.5 rounded-md p-2 font-mono text-xs"
        :aria-label="t('deploy.run.steps')"
        data-testid="deploy.logs.deploys.steps"
      >
        <li
          v-for="step in run.steps"
          :key="step.id"
          class="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-3 rounded px-2 py-1"
          :class="step.state === 'failed' ? 'bg-danger-soft text-danger' : 'text-text-2'"
          :data-state="step.state"
          :data-testid="`deploy.logs.deploys.step.${step.id}`"
        >
          <span class="text-text-3 tabular-nums">{{ time(step.startedAt) }}</span>
          <span class="min-w-0 break-words">
            {{ label(step) }}
            <Check v-if="step.state === 'ok'" class="inline size-3.5 align-[-2px]" aria-hidden="true" />
            <X v-else-if="step.state === 'failed'" class="inline size-3.5 align-[-2px]" aria-hidden="true" />
            <span class="sr-only">{{ t(`deploy.stepState.${step.state}`) }}</span>
            <span v-if="step.state === 'failed' && firstLine" class="block" v-text="firstLine" />
          </span>
        </li>
      </ol>
    </template>
  </div>
</template>

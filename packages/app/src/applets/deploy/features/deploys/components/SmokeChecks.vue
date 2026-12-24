<script setup lang="ts">
import type { SmokeCheckResult } from '@suite/contracts';
import { RotateCcw, ShieldCheck } from '@lucide/vue';
import { CommonButton, CommonSpinner } from '@suite/ui-kit';
import { computed, nextTick, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import StatusPill from '#app/shared/components/StatusPill.vue';
import { formatDateTime } from '#app/shared/dates';
import { useShell } from '#app/shell/use-shell';
import { useSmokeRuns } from '../composables/smoke';
import {
  smokeCounts,
  smokeExpectText,
  smokeResultText,
  smokeRunTone,
  smokeTone,
} from '../composables/smoke-view';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';

// A deploy's smoke checks (deploy Phase 4 plan §3.1.2, DEPLOY-38, workflow 10): the recipe's read-only checks, each
// with what it expects, and the run on screen with each check's result. Run runs them against `deployId` on the press
// only; nothing runs when the view opens, from a hand-off or a link. Results are the core's counts, numbers, booleans,
// codes and class names, worded from the locale and shown as text. A run that failed or couldn't all run offers
// Roll back…, which opens the environment's Releases (deploy.rollback): nothing rolls back by itself. `history` lists
// the environment's recent runs (the Smoke checks tab), each opening its results.
const props = defineProps<{ environmentKey: string; deployId: string | null; history?: boolean }>();
const { t } = useI18n();
const ctx = useShell();
const targets = useTargetsStore();
const ui = useDeployUiStore();
const title = useTemplateRef<HTMLElement>('title');

const smoke = useSmokeRuns(() => ({
  projectId: targets.projectId,
  environmentKey: props.environmentKey,
  deployId: props.history ? null : props.deployId,
}));
const checks = computed(() => targets.recipe?.section?.recipe.smoke?.checks ?? []);
const envName = computed(() => targets.environment(props.environmentKey)?.name ?? props.environmentKey);
const shown = computed(() => smoke.shown.value);
const running = computed(() => shown.value?.state === 'running');
const canRun = computed(
  () => props.deployId !== null && checks.value.length > 0 && !running.value && !smoke.starting.value,
);
/** Why Run smoke checks is off while the checks run; no checks and no live release say so below. */
const runOff = computed(() => (running.value || smoke.starting.value ? t('deploy.off.smoke') : null));
const offersRollback = computed(() => shown.value?.state === 'failed' || shown.value?.state === 'error');

/** The run's results in its order, then the recipe's checks it didn't reach (or that are new since). */
const rows = computed(() => {
  const results: readonly SmokeCheckResult[] = shown.value?.checks ?? [];
  const byId = new Map(checks.value.map((check) => [check.id, check]));
  return [
    ...results.map((result) => ({
      id: result.id,
      name: result.name,
      kind: result.kind,
      check: byId.get(result.id) ?? null,
      result,
    })),
    ...checks.value
      .filter((check) => !results.some((result) => result.id === check.id))
      .map((check) => ({ id: check.id, name: check.name, kind: check.kind, check, result: null })),
  ];
});

function run(): void {
  if (props.deployId !== null && canRun.value) void smoke.start(props.deployId);
}

const rollback = (): void =>
  void ctx.commands
    .execute('deploy.rollback', { environmentKey: props.environmentKey })
    .catch(() => undefined);

// deploy.runSmokeChecks opened this deploy: focus moves to the checks, and nothing runs.
watch(
  () => ui.smokeAsked,
  async (asked) => {
    if (props.history || asked === null || asked !== props.deployId) return;
    await nextTick();
    title.value?.scrollIntoView?.({ block: 'nearest' });
    title.value?.focus();
  },
  { immediate: true },
);
</script>

<template>
  <section class="grid gap-2" data-testid="deploy.smoke" :aria-labelledby="`deploy-smoke-${environmentKey}`">
    <div class="flex flex-wrap items-center gap-2">
      <h3
        :id="`deploy-smoke-${environmentKey}`"
        ref="title"
        tabindex="-1"
        class="text-text-2 text-xs font-medium outline-none"
        data-testid="deploy.smoke.title"
      >
        {{ t('deploy.smoke.title') }}
      </h3>
      <template v-if="shown">
        <StatusPill
          :tone="smokeRunTone(shown.state)"
          :label="t(`deploy.smoke.state.${shown.state}`)"
          data-testid="deploy.smoke.state"
        />
        <CommonSpinner v-if="running" class="text-text-3 size-3.5" aria-hidden="true" />
        <span class="text-text-2 text-xs tabular-nums" data-testid="deploy.smoke.counts">{{
          smokeCounts(shown, t)
        }}</span>
      </template>
      <CommonButton
        size="sm"
        variant="outline"
        class="ml-auto"
        :disabled="!canRun"
        :disabled-reason="runOff"
        data-testid="deploy.smoke.run"
        @click="run"
      >
        <ShieldCheck class="size-3.5" aria-hidden="true" />
        {{ t('deploy.smoke.run') }}
      </CommonButton>
    </div>
    <p v-if="runOff" class="text-text-3 text-xs" data-testid="deploy.smoke.run.disabledReason">
      {{ runOff }}
    </p>
    <p class="text-text-3 text-xs">{{ t('deploy.smoke.intro') }}</p>
    <p v-if="checks.length === 0" class="text-text-2 text-sm" data-testid="deploy.smoke.noChecks">
      {{ t('deploy.smoke.noChecks') }}
    </p>
    <p v-else-if="deployId === null" class="text-text-2 text-sm" data-testid="deploy.smoke.noLive">
      {{ t('deploy.smoke.noLive', { environment: envName }) }}
    </p>
    <p v-if="shown" class="sr-only" aria-live="polite" data-testid="deploy.smoke.announce">
      {{ t(`deploy.smoke.state.${shown.state}`) }}
    </p>
    <ul v-if="rows.length > 0" class="grid gap-1" :aria-label="t('deploy.smoke.title')">
      <li
        v-for="row in rows"
        :key="row.id"
        class="border-line grid grid-cols-[5.5rem_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-0.5 rounded-md border px-3 py-1.5 text-xs"
        :data-testid="`deploy.smoke.check.${row.id}`"
      >
        <!-- The pill keeps its own width in its column, not the column's. -->
        <StatusPill
          v-if="row.result"
          class="justify-self-start"
          :tone="smokeTone(row.result.status)"
          :label="t(`deploy.smoke.status.${row.result.status}`)"
        />
        <StatusPill v-else class="justify-self-start" tone="neutral" :label="t('deploy.smoke.notRun')" />
        <span class="grid min-w-0 gap-0.5">
          <span class="text-text font-medium break-words">{{ row.name }}</span>
          <span class="text-text-3">{{
            row.check
              ? t('deploy.smoke.kindExpect', {
                  kind: t(`deploy.smoke.kind.${row.kind}`),
                  expect: smokeExpectText(row.check, t),
                })
              : t(`deploy.smoke.kind.${row.kind}`)
          }}</span>
          <span
            v-if="row.result"
            class="text-text-2 break-words"
            :data-testid="`deploy.smoke.check.${row.id}.result`"
            >{{ smokeResultText(row.result, t) }}</span
          >
        </span>
        <span v-if="row.result?.ms != null" class="text-text-3 tabular-nums">{{
          t('deploy.smoke.ms', { ms: row.result.ms })
        }}</span>
      </li>
    </ul>
    <div
      v-if="offersRollback"
      class="bg-danger-soft flex flex-wrap items-center gap-2 rounded-[var(--suite-radius-card)] px-3 py-2 text-sm"
      role="status"
      data-testid="deploy.smoke.failure"
    >
      <span class="min-w-0 flex-1">{{ t('deploy.smoke.rollbackHint') }}</span>
      <CommonButton size="sm" variant="outline" data-testid="deploy.smoke.rollback" @click="rollback">
        <RotateCcw class="size-3.5" aria-hidden="true" />
        {{ t('deploy.smoke.rollback') }}
      </CommonButton>
    </div>
    <!-- As far below the checks as the tab's sections are apart. -->
    <div v-if="history" class="mt-6 grid gap-1.5">
      <h4 class="text-text-2 text-xs font-medium">{{ t('deploy.smoke.history') }}</h4>
      <p v-if="smoke.runs.value.length === 0" class="text-text-3 text-sm" data-testid="deploy.smoke.none">
        {{ t('deploy.smoke.none', { environment: envName }) }}
      </p>
      <ul v-else class="grid gap-0.5" :aria-label="t('deploy.smoke.history')">
        <li v-for="entry in smoke.runs.value" :key="entry.smokeRunId">
          <button
            type="button"
            class="hover:bg-surface-3 focus-visible:ring-ring flex w-full flex-wrap items-center gap-2 rounded-[var(--suite-radius-control)] px-3 py-1.5 text-left text-xs outline-none focus-visible:ring-2"
            :aria-current="shown?.smokeRunId === entry.smokeRunId ? 'true' : undefined"
            :data-testid="`deploy.smoke.history.${entry.smokeRunId}`"
            @click="smoke.select(entry.smokeRunId)"
          >
            <StatusPill :tone="smokeRunTone(entry.state)" :label="t(`deploy.smoke.state.${entry.state}`)" />
            <span class="text-text-2 tabular-nums">{{ smokeCounts(entry, t) }}</span>
            <span class="text-text-3">{{ t(`deploy.smoke.trigger.${entry.trigger}`) }}</span>
            <span class="text-text-3 ml-auto tabular-nums">{{
              t('deploy.smoke.startedAt', { time: formatDateTime(entry.startedAt) })
            }}</span>
          </button>
        </li>
      </ul>
    </div>
  </section>
</template>

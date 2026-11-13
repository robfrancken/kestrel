<script setup lang="ts">
import { toSuiteError, type SnapshotPlan, type SuiteError } from '@suite/contracts';
import {
  CommonBadge,
  CommonButton,
  CommonChip,
  CommonCollapsible,
  CommonCollapsibleContent,
  CommonCollapsibleTrigger,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonIconTile,
  CommonInput,
  CommonLabel,
  CommonNotice,
  CommonSpinner,
} from '@suite/ui-kit';
import { ArrowRight, ChevronRight, Copy, Database } from '@lucide/vue';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { useCore, useShell } from '#app/shell/use-shell';
import { useCloneStore } from '../stores/clone';

// The clone dialog (capture and snapshot design §13.3, workflow 11): the core's plan for the hand-off's tables, shown
// before anything runs: the masking table, the columns to check by hand, what masking doesn't promise, and every step
// as text (statements and the tools' argv, never a password, the salt or the date shift). Clone applies exactly the
// plan shown, with its confirmation; the core asks its approval in its own box. A new target name plans again first.
const ui = useCloneStore();
const core = useCore();
const shell = useShell();
const connections = useConnectionsStore();
const { t } = useI18n();

const request = computed(() => ui.request);
const database = shallowRef('');
const plan = shallowRef<SnapshotPlan | null>(null);
/** The target name the plan was made for. */
const plannedFor = shallowRef<string | null>(null);
const error = shallowRef<SuiteError | null>(null);
const busy = shallowRef(false);

const nameOf = (connectionId: string) => connections.byId(connectionId)?.name ?? connectionId;
const stale = computed(() => plan.value !== null && plannedFor.value !== database.value.trim());
const canApply = computed(() => plan.value !== null && !stale.value && !busy.value);
// UI clarity: why Clone is disabled, or null when it isn't. A plan made for another name says so under the name
// (`clone.stale`), and planning shows its spinner.
const applyBlocked = computed(() => {
  if (busy.value) return plan.value === null ? null : t('clone.blocked.applying');
  if (database.value.trim() === '') return t('clone.blocked.noName');
  if (stale.value || plan.value !== null) return null;
  return t(error.value ? 'clone.blocked.failed' : 'clone.blocked.noPlan');
});
// Apply says what happens to the target database the plan was made for.
const applyLabel = computed(() => {
  const target = plan.value?.target;
  if (!target) return t('clone.apply');
  return t(target.replaced ? 'clone.applyReplace' : 'clone.applyCreate', { database: target.database });
});

async function makePlan(): Promise<void> {
  const current = request.value;
  const into = database.value.trim();
  if (current === null || into === '') return;
  busy.value = true;
  error.value = null;
  plan.value = null;
  try {
    plan.value = await core.snapshots.plan({
      action: 'clone',
      from: {
        connectionId: current.from.connectionId,
        database: current.from.database,
        tables: current.tables,
      },
      into: { connectionId: current.into.connectionId, database: into },
      masking: current.masking,
    });
    plannedFor.value = into;
  } catch (failure) {
    error.value = toSuiteError(failure);
  } finally {
    busy.value = false;
  }
}

watch(
  () => ui.opened,
  () => {
    if (request.value === null) return;
    database.value = request.value.into.database;
    plannedFor.value = null;
    void makePlan();
  },
  { immediate: true },
);

async function apply(): Promise<void> {
  const shown = plan.value;
  if (shown === null || !canApply.value) return;
  busy.value = true;
  try {
    await core.snapshots.apply({
      planId: shown.planId,
      ...(shown.confirmation ? { confirmationToken: shown.confirmation.token } : {}),
    });
    // One line (UI-14).
    shell.toasts.show({ kind: 'info', title: t('clone.started', { database: plannedFor.value }) });
    ui.close();
  } catch (failure) {
    // A plan is taken by its first apply: what was shown can't run again.
    error.value = toSuiteError(failure);
    plan.value = null;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <CommonDialog :open="request !== null" @update:open="(open: boolean) => !open && ui.close()">
    <CommonDialogContent
      v-if="request"
      class="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-2xl"
      data-testid="clone.dialog"
    >
      <CommonDialogHeader class="flex-row items-start gap-3">
        <CommonIconTile :size="40" applet="database"><Copy aria-hidden="true" /></CommonIconTile>
        <div class="flex min-w-0 flex-col gap-1.5">
          <CommonDialogTitle>{{ t('clone.title') }}</CommonDialogTitle>
          <CommonDialogDescription class="sr-only" data-testid="clone.source">
            {{
              t('clone.source', {
                connection: nameOf(request.from.connectionId),
                environment: request.from.environment,
                database: request.from.database,
              })
            }}
          </CommonDialogDescription>
          <div class="flex flex-wrap items-center gap-1" :aria-label="t('clone.tables')">
            <CommonChip v-for="table in request.tables" :key="table" mono translate="no">{{
              table
            }}</CommonChip>
          </div>
        </div>
      </CommonDialogHeader>

      <div class="grid min-w-0 gap-4">
        <div class="grid grid-cols-[1fr_auto_1fr] items-center gap-3" aria-hidden="true">
          <div
            v-for="(side, i) in [request.from, request.into]"
            :key="i"
            class="bg-neutral-soft/60 flex min-w-0 items-center gap-3 rounded-[12px] px-3 py-3"
            :class="i === 1 ? 'col-start-3' : ''"
            :data-testid="i === 0 ? 'clone.from' : 'clone.into'"
          >
            <CommonIconTile :size="32" applet="database"><Database aria-hidden="true" /></CommonIconTile>
            <span class="flex min-w-0 flex-col items-start gap-1">
              <span class="truncate font-semibold" translate="no">{{
                i === 0 ? nameOf(side.connectionId) : database || nameOf(side.connectionId)
              }}</span>
              <EnvironmentBadge :environment="side.tag" :label="side.environment" />
            </span>
          </div>
          <ArrowRight class="text-text-3 col-start-2 row-start-1 size-4" />
        </div>

        <form class="flex items-end gap-2" @submit.prevent="makePlan">
          <div class="grid flex-1 gap-1">
            <CommonLabel for="clone-database">{{
              t('clone.database', { connection: nameOf(request.into.connectionId) })
            }}</CommonLabel>
            <CommonInput
              id="clone-database"
              v-model="database"
              class="font-mono"
              data-testid="clone.database"
            />
          </div>
          <CommonButton type="submit" variant="outline" :disabled="busy" data-testid="clone.plan">
            {{ t('clone.plan') }}
          </CommonButton>
        </form>
        <p v-if="stale" id="clone-stale" class="text-muted-foreground text-xs" data-testid="clone.stale">
          {{ t('clone.stale') }}
        </p>

        <div v-if="busy && plan === null" class="text-muted-foreground flex items-center gap-2 text-sm">
          <CommonSpinner class="size-4" />
          {{ t('clone.planning') }}
        </div>
        <ErrorBlock v-if="error" :error="error" :title="t('clone.failed')" />

        <template v-if="plan">
          <section class="grid gap-1.5">
            <h3 class="text-text-3 m-0 text-xs font-medium tracking-wide uppercase">
              {{ t('clone.masking.title') }}
            </h3>
            <!-- The hand-off always masks by the project file: an empty list means nothing needed it. -->
            <p
              v-if="plan.masking.length === 0"
              class="text-muted-foreground m-0 text-sm"
              data-testid="clone.masking.none"
            >
              {{ t('clone.masking.noneFound') }}
            </p>
            <ul v-else class="border-line divide-line-faint m-0 list-none divide-y rounded-[12px] border p-0">
              <li
                v-for="entry in plan.masking"
                :key="`${entry.table}.${entry.column}`"
                class="flex min-w-0 items-center gap-3 px-3 py-2"
                data-testid="clone.masking.row"
              >
                <span class="min-w-0 flex-1 truncate font-mono text-xs" translate="no">{{
                  `${entry.table}.${entry.column}`
                }}</span>
                <span class="text-text-3 truncate text-xs">{{ t(`clone.reason.${entry.reason}`) }}</span>
                <ArrowRight class="text-text-3 size-3.5 shrink-0" aria-hidden="true" />
                <span class="sr-only">{{ t('clone.masking.fn') }}</span>
                <CommonBadge tone="info" :dot="false" class="font-mono">{{
                  t(`clone.fn.${entry.fn}`)
                }}</CommonBadge>
              </li>
            </ul>
          </section>

          <div class="flex flex-wrap items-center gap-2">
            <ul
              v-if="plan.checkByHand.length > 0"
              class="m-0 flex list-none flex-wrap gap-1.5 p-0"
              :title="t('clone.checkByHand.description')"
              data-testid="clone.checkByHand"
            >
              <li
                v-for="entry in plan.checkByHand"
                :key="`${entry.table}.${entry.column}`"
                data-testid="clone.checkByHand.row"
              >
                <CommonBadge tone="warning">{{
                  t('clone.checkByHand.badge', { column: `${entry.table}.${entry.column}` })
                }}</CommonBadge>
              </li>
            </ul>
            <span class="flex-1" />
            <CommonCollapsible class="contents">
              <CommonCollapsibleTrigger as-child>
                <CommonButton
                  variant="ghost"
                  size="sm"
                  class="group text-text-2 w-fit"
                  data-testid="clone.stepsToggle"
                >
                  <ChevronRight
                    class="size-4 transition-transform group-data-[state=open]:rotate-90"
                    aria-hidden="true"
                  />
                  {{ t('clone.steps', { count: plan.steps.length }) }}
                </CommonButton>
              </CommonCollapsibleTrigger>
              <CommonCollapsibleContent force-mount class="basis-full data-[state=closed]:hidden">
                <ol class="grid gap-2 pt-2">
                  <li v-for="(step, n) in plan.steps" :key="n" class="grid gap-1" data-testid="clone.step">
                    <span class="text-sm">{{ step.title }}</span>
                    <pre
                      v-if="step.sql || step.argv"
                      class="bg-muted overflow-x-auto rounded p-2 font-mono text-xs whitespace-pre-wrap"
                      >{{ step.sql ?? step.argv?.join(' ') }}</pre>
                  </li>
                </ol>
              </CommonCollapsibleContent>
            </CommonCollapsible>
          </div>

          <p class="text-muted-foreground m-0 text-xs" data-testid="clone.limits">{{ t('clone.limits') }}</p>

          <CommonNotice v-if="plan.target?.replaced" tone="failed" data-testid="clone.replaced">
            {{ t('clone.replaced', { database: plan.target.database }) }}
          </CommonNotice>
        </template>
      </div>

      <CommonDialogFooter>
        <p
          v-if="applyBlocked"
          class="text-muted-foreground self-center text-xs sm:mr-auto"
          data-testid="clone.disabledReason"
        >
          {{ applyBlocked }}
        </p>
        <CommonButton variant="secondary" data-testid="clone.cancel" @click="ui.close()">
          {{ t('clone.cancel') }}
        </CommonButton>
        <CommonButton
          :variant="plan?.target?.replaced ? 'destructive' : 'default'"
          :disabled="!canApply"
          :disabled-reason="applyBlocked"
          :aria-describedby="stale ? 'clone-stale' : undefined"
          data-testid="clone.apply"
          @click="apply"
        >
          <Copy aria-hidden="true" />
          {{ applyLabel }}
        </CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>

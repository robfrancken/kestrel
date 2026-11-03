<script setup lang="ts">
import { toSuiteError, type SnapshotPlan, type SuiteError } from '@suite/contracts';
import {
  CommonAlert,
  CommonAlertDescription,
  CommonBadge,
  CommonButton,
  CommonCollapsible,
  CommonCollapsibleContent,
  CommonCollapsibleTrigger,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonInput,
  CommonLabel,
  CommonSpinner,
  CommonTable,
  CommonTableBody,
  CommonTableCell,
  CommonTableHead,
  CommonTableHeader,
  CommonTableRow,
} from '@suite/ui-kit';
import { ChevronRight, TriangleAlert } from '@lucide/vue';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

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
    shell.toasts.show({
      kind: 'info',
      title: t('clone.started', { database: plannedFor.value }),
      description: t('clone.startedDescription', { database: plannedFor.value }),
    });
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
      class="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-3xl"
      data-testid="clone.dialog"
    >
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('clone.title') }}</CommonDialogTitle>
        <CommonDialogDescription data-testid="clone.source">
          {{
            t('clone.source', {
              connection: nameOf(request.from.connectionId),
              environment: request.from.environment,
              database: request.from.database,
            })
          }}
        </CommonDialogDescription>
      </CommonDialogHeader>

      <div class="grid min-w-0 gap-4">
        <div class="flex flex-wrap items-center gap-1" :aria-label="t('clone.tables')">
          <CommonBadge v-for="table in request.tables" :key="table" variant="secondary" class="font-mono">
            {{ table }}
          </CommonBadge>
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
          <CommonAlert v-if="plan.target?.replaced" variant="destructive" data-testid="clone.replaced">
            <TriangleAlert class="size-4" aria-hidden="true" />
            <CommonAlertDescription>{{
              t('clone.replaced', { database: plan.target.database })
            }}</CommonAlertDescription>
          </CommonAlert>

          <section class="grid gap-1">
            <h3 class="text-sm font-semibold">{{ t('clone.masking.title') }}</h3>
            <!-- The hand-off always masks by the project file: an empty table means nothing needed it. -->
            <p
              v-if="plan.masking.length === 0"
              class="text-muted-foreground text-sm"
              data-testid="clone.masking.none"
            >
              {{ t('clone.masking.noneFound') }}
            </p>
            <CommonTable v-else>
              <CommonTableHeader>
                <CommonTableRow>
                  <CommonTableHead>{{ t('clone.masking.table') }}</CommonTableHead>
                  <CommonTableHead>{{ t('clone.masking.column') }}</CommonTableHead>
                  <CommonTableHead>{{ t('clone.masking.fn') }}</CommonTableHead>
                  <CommonTableHead>{{ t('clone.masking.reason') }}</CommonTableHead>
                </CommonTableRow>
              </CommonTableHeader>
              <CommonTableBody>
                <CommonTableRow
                  v-for="entry in plan.masking"
                  :key="`${entry.table}.${entry.column}`"
                  data-testid="clone.masking.row"
                >
                  <CommonTableCell class="font-mono text-xs">{{ entry.table }}</CommonTableCell>
                  <CommonTableCell class="font-mono text-xs">{{ entry.column }}</CommonTableCell>
                  <CommonTableCell>{{ t(`clone.fn.${entry.fn}`) }}</CommonTableCell>
                  <CommonTableCell class="text-muted-foreground">{{
                    t(`clone.reason.${entry.reason}`)
                  }}</CommonTableCell>
                </CommonTableRow>
              </CommonTableBody>
            </CommonTable>
          </section>

          <section v-if="plan.checkByHand.length > 0" class="grid gap-1" data-testid="clone.checkByHand">
            <h3 class="text-sm font-semibold">{{ t('clone.checkByHand.title') }}</h3>
            <p class="text-muted-foreground text-sm">{{ t('clone.checkByHand.description') }}</p>
            <ul class="flex flex-wrap gap-1">
              <li
                v-for="entry in plan.checkByHand"
                :key="`${entry.table}.${entry.column}`"
                data-testid="clone.checkByHand.row"
              >
                <CommonBadge variant="outline" class="font-mono">{{
                  `${entry.table}.${entry.column}`
                }}</CommonBadge>
              </li>
            </ul>
          </section>

          <p class="text-muted-foreground text-xs" data-testid="clone.limits">{{ t('clone.limits') }}</p>

          <CommonCollapsible>
            <CommonCollapsibleTrigger as-child>
              <CommonButton variant="ghost" size="sm" class="group w-fit" data-testid="clone.stepsToggle">
                <ChevronRight
                  class="size-4 transition-transform group-data-[state=open]:rotate-90"
                  aria-hidden="true"
                />
                {{ t('clone.steps', { count: plan.steps.length }) }}
              </CommonButton>
            </CommonCollapsibleTrigger>
            <CommonCollapsibleContent force-mount class="data-[state=closed]:hidden">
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
        <CommonButton variant="outline" data-testid="clone.cancel" @click="ui.close()">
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
          {{ applyLabel }}
        </CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>

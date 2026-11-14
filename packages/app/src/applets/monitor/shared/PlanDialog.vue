<script setup lang="ts">
import { ArrowRight } from '@lucide/vue';
import {
  isSuiteError,
  toSuiteError,
  type MonitorChangePlan,
  type ServerJobState,
  type SuiteError,
} from '@suite/contracts';
import {
  CommonBadge,
  CommonButton,
  CommonChip,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonLoadingRows,
  CommonNotice,
  type CommonStatusTone,
} from '@suite/ui-kit';
import { computed, onUnmounted, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { errorText } from '#app/shared/error-text';
import LazyFeatureComponent from '#app/shell/components/LazyFeatureComponent.vue';
import { useNow } from '#app/shell/components/home/age';
import { useShell, useShellInternal } from '#app/shell/use-shell';
import { ago } from './look';

// One upkeep plan (monitor applet design §4.9, §4.10; MON-32 to MON-35): it is made when the dialog opens, then shown
// exactly as it will run. Above, what this area changes (the packages from → to, what a reboot stops and the kernel it
// comes back with, the units, what the watcher change does); below, {applet.deploy}'s own review of the change set
// (its warnings, operations, the hosts the Server reaches, the rung), drawn through the registry as
// `deploy.changePlan`, so neither applet imports the other. Approve asks the core to apply this plan's hash: the core
// walks its rung through the shell's confirm (typed on production), then starts {applet.deploy}'s job, whose progress
// follows deploy.job.changed and whose page Show job opens. A plan that changed or expired is planned again; nothing
// runs without the approval.
type Area = 'updates' | 'reboot' | 'restart' | 'watcher';
const props = defineProps<{
  area: Area;
  serverId: string;
  serverName: string;
  /** Makes the plan: when the dialog opens, and on Plan again. */
  make: () => Promise<MonitorChangePlan>;
  /** Applies it: the core walks its rung, then starts the job. */
  apply: (plan: MonitorChangePlan) => Promise<{ jobId: string }>;
}>();
const open = defineModel<boolean>('open', { required: true });
const emit = defineEmits<{ started: [jobId: string] }>();
const { t } = useI18n();
const ctx = useShell();
const now = useNow();
const tr = (key: string, params?: Record<string, unknown>, plural?: number): string =>
  ctx.i18n.t(key, params, plural);
const reviewer = useShellInternal().registry.tabTypes.get('deploy.changePlan') ?? null;

type Step = 'planning' | 'shown' | 'applying' | 'started' | 'failed';
const step = shallowRef<Step>('planning');
const plan = shallowRef<MonitorChangePlan | null>(null);
const failure = shallowRef<SuiteError | null>(null);
const stale = shallowRef(false);
const jobId = shallowRef<string | null>(null);
const jobState = shallowRef<ServerJobState | null>(null);

const prefix = computed(() => `monitor.${props.area}.plan`);
const expired = computed(
  () => plan.value !== null && now.value.getTime() >= Date.parse(plan.value.expiresAt),
);
const blocked = computed(() => plan.value?.rung.rung === 'block');
const detail = computed(() => plan.value?.detail ?? null);
const reviewTab = computed(() =>
  plan.value === null
    ? null
    : {
        id: 'deploy.changePlan',
        type: 'deploy.changePlan',
        title: '',
        connectionId: null,
        pinned: false,
        payload: {
          operations: plan.value.operations,
          warnings: plan.value.warnings,
          serverReaches: plan.value.serverReaches,
          rung: plan.value.rung,
          prefix: `${prefix.value}.change`,
        },
      },
);

async function makePlan(): Promise<void> {
  [step.value, failure.value, stale.value, plan.value] = ['planning', null, false, null];
  try {
    plan.value = await props.make();
    step.value = 'shown';
  } catch (error) {
    [failure.value, step.value] = [toSuiteError(error), 'failed'];
  }
}

/** The user declined the confirm: nothing ran, and the plan stays on screen. */
const DECLINED = new Set(['PROMPT_CANCELLED', 'CANCELLED']);
async function approve(): Promise<void> {
  const shown = plan.value;
  if (!shown || step.value !== 'shown') return;
  [step.value, failure.value] = ['applying', null];
  try {
    const started = await props.apply(shown);
    [jobId.value, step.value] = [started.jobId, 'started'];
    emit('started', started.jobId);
    void ctx.core.deploy.jobs
      .get({ jobId: started.jobId })
      .then((job) => (jobState.value ??= job.state))
      .catch(() => undefined);
  } catch (error) {
    step.value = 'shown';
    if (isSuiteError(error) && error.code === 'PREVIEW_REQUIRED') stale.value = true;
    else if (!(isSuiteError(error) && DECLINED.has(error.code))) failure.value = toSuiteError(error);
  }
}

const stopJob = ctx.core.on('deploy.job.changed', ({ job }) => {
  if (job.jobId === jobId.value) jobState.value = job.state;
});
onUnmounted(stopJob);

watch(
  open,
  (isOpen) => {
    if (!isOpen) return;
    [jobId.value, jobState.value] = [null, null];
    void makePlan();
  },
  { immediate: true },
);

const JOB_TONES: Record<ServerJobState, CommonStatusTone> = {
  running: 'info',
  waitingGuard: 'info',
  succeeded: 'success',
  failed: 'danger',
  reverted: 'warning',
  cancelled: 'neutral',
  detached: 'warning',
};
const showJob = (): void => {
  if (jobId.value === null) return;
  open.value = false;
  void ctx.commands
    .execute('deploy.openServer', { payload: { serverId: props.serverId, jobId: jobId.value } })
    .catch(() => undefined);
};
const approveLabel = computed(() =>
  detail.value?.area === 'monitorWatcher'
    ? t(`monitor.plan.approve.watcher.${detail.value.action}`)
    : t(`monitor.plan.approve.${props.area}`),
);
const refreshed = computed(() =>
  detail.value?.area === 'updates'
    ? t('monitor.plan.refreshed', { ago: ago(detail.value.refreshedAt, now.value, tr) })
    : '',
);
</script>

<template>
  <CommonDialog v-model:open="open">
    <CommonDialogContent class="flex max-h-[85vh] flex-col sm:max-w-3xl" :data-testid="prefix">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t(`monitor.plan.title.${area}`, { server: serverName }) }}</CommonDialogTitle>
        <CommonDialogDescription>{{ t(`monitor.plan.description.${area}`) }}</CommonDialogDescription>
      </CommonDialogHeader>

      <div class="grid min-h-0 flex-1 content-start gap-4 overflow-auto">
        <CommonLoadingRows v-if="step === 'planning'" :label="t('monitor.plan.planning')" :rows="3" />
        <CommonNotice v-else-if="step === 'failed'" tone="danger" :data-testid="`${prefix}.failed`">{{
          failure ? errorText(failure, ctx.i18n) : ''
        }}</CommonNotice>

        <template v-else-if="plan && detail">
          <section v-if="step === 'started'" class="grid gap-2" :data-testid="`${prefix}.started`">
            <p class="text-text m-0 text-sm">{{ t('monitor.plan.started') }}</p>
            <p class="m-0 flex items-center gap-2 text-sm">
              <span class="text-text-2">{{ t('monitor.plan.job') }}</span>
              <CommonBadge
                :tone="jobState ? JOB_TONES[jobState] : 'info'"
                :data-testid="`${prefix}.jobState`"
                :data-state="jobState ?? 'started'"
                >{{ t(`monitor.plan.jobState.${jobState ?? 'started'}`) }}</CommonBadge
              >
            </p>
          </section>

          <template v-else>
            <!-- What this area changes, in its own terms. -->
            <section
              v-if="detail.area === 'updates'"
              class="grid gap-1.5"
              :data-testid="`${prefix}.packages`"
            >
              <ul role="list" class="m-0 flex list-none flex-col p-0">
                <li
                  v-for="pkg in detail.packages"
                  :key="pkg.name"
                  class="border-line-faint flex flex-wrap items-center gap-x-3 gap-y-1 border-t py-2 text-sm first:border-t-0"
                  :data-testid="`${prefix}.package.${pkg.name}`"
                >
                  <span class="text-text min-w-32 flex-1 font-mono" translate="no">{{ pkg.name }}</span>
                  <CommonChip v-if="pkg.from" mono translate="no">{{ pkg.from }}</CommonChip>
                  <span v-else class="text-text-3 text-xs">{{ t('monitor.plan.new') }}</span>
                  <ArrowRight class="text-text-3 size-3.5" aria-hidden="true" />
                  <CommonChip mono translate="no">{{ pkg.to }}</CommonChip>
                  <CommonBadge v-if="pkg.security" tone="warning">{{
                    t('monitor.plan.security')
                  }}</CommonBadge>
                </li>
              </ul>
              <p class="text-text-3 m-0 text-xs">{{ refreshed }}</p>
            </section>
            <section
              v-else-if="detail.area === 'reboot'"
              class="grid gap-2 text-sm"
              :data-testid="`${prefix}.reboot`"
            >
              <p v-if="detail.kernel" class="m-0 flex flex-wrap items-center gap-2">
                <span class="text-text-2">{{ t('monitor.plan.kernel') }}</span>
                <CommonChip mono translate="no">{{ detail.kernel }}</CommonChip>
              </p>
              <div v-if="detail.stops.length > 0" class="flex flex-wrap items-center gap-1.5">
                <span class="text-text-2">{{ t('monitor.plan.stops') }}</span>
                <CommonChip v-for="name in detail.stops" :key="name" mono translate="no">{{
                  name
                }}</CommonChip>
              </div>
              <p
                v-if="detail.siblings.length > 0"
                class="text-text-2 m-0"
                :data-testid="`${prefix}.siblings`"
              >
                {{ t('monitor.plan.siblings', { servers: detail.siblings.map((s) => s.name).join(', ') }) }}
              </p>
            </section>
            <section
              v-else-if="detail.area === 'restart'"
              class="flex flex-wrap items-center gap-1.5 text-sm"
            >
              <span class="text-text-2">{{ t('monitor.plan.units') }}</span>
              <CommonChip v-for="unit in detail.units" :key="unit" mono translate="no">{{ unit }}</CommonChip>
            </section>
            <p v-else class="text-text m-0 text-sm" :data-testid="`${prefix}.action`">
              {{ t(`monitor.plan.watcherAction.${detail.action}`) }}
            </p>

            <!-- {applet.deploy}'s review of the change set: warnings, operations, reach and rung. -->
            <LazyFeatureComponent
              v-if="reviewer && reviewTab"
              :key="plan.planId"
              :loader="reviewer.component"
              :component-props="{ tab: reviewTab }"
            />
          </template>
        </template>

        <p
          v-if="stale || expired"
          class="bg-warning-soft text-text m-0 rounded-[var(--suite-radius-card)] px-3 py-2 text-xs font-medium"
          role="alert"
          :data-testid="`${prefix}.stale`"
        >
          {{ t(expired ? 'monitor.plan.expired' : 'monitor.plan.changed') }}
        </p>
        <CommonNotice v-if="failure && step === 'shown'" tone="danger" :data-testid="`${prefix}.error`">{{
          errorText(failure, ctx.i18n)
        }}</CommonNotice>
      </div>

      <CommonDialogFooter class="items-center gap-2">
        <template v-if="step === 'started'">
          <CommonButton variant="secondary" :data-testid="`${prefix}.showJob`" @click="showJob">{{
            t('monitor.plan.showJob')
          }}</CommonButton>
          <CommonButton :data-testid="`${prefix}.close`" @click="open = false">{{
            t('monitor.plan.close')
          }}</CommonButton>
        </template>
        <template v-else>
          <CommonButton variant="secondary" :data-testid="`${prefix}.discard`" @click="open = false">{{
            t('monitor.plan.discard')
          }}</CommonButton>
          <CommonButton
            v-if="stale || expired || step === 'failed'"
            :data-testid="`${prefix}.again`"
            @click="makePlan"
            >{{ t('monitor.plan.again') }}</CommonButton
          >
          <CommonButton
            v-else
            :disabled="step !== 'shown' || blocked"
            :data-testid="`${prefix}.approve`"
            @click="approve"
            >{{ approveLabel }}</CommonButton
          >
        </template>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>

<script setup lang="ts">
import type { DeployRun } from '@suite/contracts';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  Clock,
  Database,
  ExternalLink,
  FileText,
  GitBranch,
  Layers,
  RotateCcw,
  RotateCw,
  Rocket,
  ShieldCheck,
  TriangleAlert,
} from '@lucide/vue';
import {
  CommonBadge,
  CommonButton,
  CommonCard,
  CommonChip,
  CommonCollapsible,
  CommonCollapsibleContent,
  CommonCollapsibleTrigger,
  CommonInput,
  CommonLabel,
  CommonMoreFold,
  CommonNotice,
  CommonIconTile,
  CommonListCard,
  CommonListRow,
  CommonPageHeader,
  CommonStatTile,
  type CommonStatusTone,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import { useShell } from '#app/shell/use-shell';
import {
  available,
  gateHandoff,
  linkedConnections,
  runHandoff,
  sqlReviewHandoff,
} from '../composables/handoffs';
import { formatDuration, orderedStatements, planThen, planWarnings, shortSha } from '../composables/view';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';
import PersonAvatar from './PersonAvatar.vue';
import RunLog from './RunLog.vue';
import RunServers from './RunServers.vue';
import StepList from './StepList.vue';

// The plan (deploy applet design §4.1 "Plan panel", §3.6; UI design pass, board OrbPlan), a page of its own while the
// run waits for approval: "← <environment>", "Deploy <ref> to <environment>", Discard and Deploy to … as its only
// buttons, then "What happens when you deploy" as numbered plain steps, the migrations' step carrying the destructive
// warning and their SQL (the destructive statements first), the warnings and release gates, and the hosts the server
// will reach, and each Server's leg on a deploy to several. The commits since the live release, the steps so far and
// the build log fold away; the footer line says the rung and how many releases can be rolled back to. Deploy to …
// approves exactly this plan (its hash); past its expiry, or once the core says it changed, Refresh plan takes its
// place. SQL and the preview's error are the server's own text: shown as text, never logged. Open in {applet.database}
// (deploy Phase 2 plan §3.8, workflow 8) shows the migrations' SQL in database's read-only review, on the environment's
// linked connection; it is hidden while that command isn't registered or the environment has no linked connection. The
// release gates (WP 15.8) show one row per result with Open in {applet.review}; their summaries are GitHub-derived
// text, shown as text. A required gate that isn't met (the core's `gateNotMet`) asks why before Deploy to … can
// approve, and the reason goes to the timeline.
const props = defineProps<{
  run: DeployRun & { plan: NonNullable<DeployRun['plan']> };
  environment: string;
  now: number;
  stale: boolean;
  busy: boolean;
}>();
const emit = defineEmits<{ approve: [overrideReason: string | undefined]; discard: []; refresh: [] }>();
const { t } = useI18n();
const ctx = useShell();
const ui = useDeployUiStore();
const targets = useTargetsStore();

const plan = computed(() => props.run.plan);
const rollback = computed(() => plan.value.kind === 'rollback');
const statements = computed(() => orderedStatements(plan.value.migrations));
const destructive = computed(() => statements.value.filter((s) => s.flags.length > 0).length);
/** Words for each step that runs after approval: deploy.plan.do.<key>, else the step's own name. */
const DO_KEYS = new Set([
  'switch',
  'health',
  'prune',
  'unlock',
  'lock',
  'build',
  'beforeSwitch',
  'afterSwitch',
  'steps',
]);
/** What happens, in order: the migrations' step even when the plan's steps don't name it but migrations are pending. */
const happens = computed(() => {
  const steps = planThen(plan.value.steps);
  const migrations = plan.value.migrations.status;
  if (!steps.some((step) => step.key === 'migrate') && (migrations === 'pending' || migrations === 'failed'))
    steps.unshift({ key: 'migrate' });
  return steps.map((step) => {
    if (step.key === 'migrate')
      return {
        key: step.key,
        text:
          migrations === 'pending'
            ? t(
                'deploy.plan.do.migrateN',
                { n: plan.value.migrations.pending.length },
                plan.value.migrations.pending.length,
              )
            : t('deploy.plan.do.migrate'),
      };
    if (!DO_KEYS.has(step.key))
      return { key: step.key, text: t(`deploy.step.${step.key}`, { n: step.n ?? 0 }) };
    return {
      key: step.key,
      text:
        step.n === undefined
          ? t(`deploy.plan.do.${step.key}`)
          : t(`deploy.plan.do.${step.key}`, { n: step.n }, step.n),
    };
  });
});
const keepReleases = computed(() => targets.recipe?.section?.recipe.keepReleases ?? null);
const expired = computed(() => props.now > Date.parse(plan.value.expiresAt));
const needsRefresh = computed(() => expired.value || props.stale);
const blocked = computed(() => plan.value.rung.rung === 'block');
const rungSource = computed(() => {
  const { source, team } = plan.value.rung;
  return source === 'team' && team
    ? t('deploy.rungSource.teamOf', { project: team.projectName, environment: team.environmentKey })
    : t(`deploy.rungSource.${source}`);
});
/** The warnings, but the destructive migrations' one, which the migrations' step carries. */
const warnings = computed(() =>
  planWarnings(plan.value).filter(
    (warning) => warning !== 'destructiveMigrations' || destructive.value === 0,
  ),
);
const gates = computed(() =>
  plan.value.gates.map((result) => ({
    result,
    unmet: result.mode !== 'advisory' && result.state !== 'approved',
    open: available(gateHandoff(props.run, result), (id) => ctx.commands.exists(id)),
  })),
);
/** The override's reason (1–500 characters), asked while a required gate isn't met. */
const reason = shallowRef('');
const needsReason = computed(() => plan.value.warnings.includes('gateNotMet'));
const canApprove = computed(() => !needsReason.value || reason.value.trim() !== '');
const approve = () => emit('approve', needsReason.value ? reason.value.trim() : undefined);
/** Why the plan's buttons are off: an answer on its way, then for approve a block or a missing override reason. */
const busyOff = computed(() => (props.busy ? t('deploy.off.plan.busy') : null));
const off = computed(() => {
  if (busyOff.value !== null) return busyOff.value;
  if (needsRefresh.value) return null;
  if (blocked.value)
    return t('deploy.off.plan.blocked', { environment: props.environment, source: rungSource.value });
  return canApprove.value ? null : t('deploy.off.plan.reason');
});
const commitCount = computed(() => plan.value.commits.length + plan.value.moreCommits);
const envTag = computed(() => targets.environment(props.run.environmentKey)?.tag ?? null);
/** The build: how long the prepare stage's steps took, and whether they all passed. */
const build = computed(() => {
  const steps = props.run.steps.filter((step) => step.stage === 'prepare');
  const ms = steps.reduce((sum, step) => sum + (step.durationMs ?? 0), 0);
  const took = steps.length === 0 ? null : formatDuration(ms);
  return {
    took: took ? t('deploy.duration', took) : '—',
    passed: steps.length > 0 && steps.every((s) => s.state === 'ok'),
  };
});
const showLog = shallowRef(false);
/** Each step's tile: its icon and tone. */
const TILES: Record<string, { icon: typeof Database; tone?: CommonStatusTone; applet?: string }> = {
  migrate: { icon: Database, tone: 'neutral' },
  switch: { icon: Layers, applet: 'deploy' },
  health: { icon: Activity, tone: 'success' },
};
const tileOf = (key: string) =>
  key === 'migrate' && destructive.value > 0
    ? { icon: Database, tone: 'danger' as const }
    : (TILES[key] ?? { icon: RotateCw, tone: 'neutral' as const });

const SQL_REVIEW = 'database.openSqlReview';
const connections = shallowRef<string[]>([]);
watch(
  () => [props.run.projectId, props.run.environmentKey] as const,
  (_now, _before, onCleanup) => {
    let stale = false;
    onCleanup(() => (stale = true));
    connections.value = [];
    if (!ctx.commands.exists(SQL_REVIEW)) return;
    void linkedConnections(props.run).then((ids) => {
      if (!stale) connections.value = ids;
    });
  },
  { immediate: true },
);
const review = computed(() =>
  available(sqlReviewHandoff(props.run, connections.value), (id) => ctx.commands.exists(id)),
);
</script>

<template>
  <section
    class="mx-auto flex w-full max-w-[1000px] flex-col gap-5 px-6 pt-9 pb-12 sm:px-10"
    aria-labelledby="deploy-plan-title"
    data-testid="deploy.plan"
  >
    <CommonPageHeader :menu-label="t('deploy.plan.title', { ref: plan.ref, environment })">
      <template #lead>
        <CommonIconTile applet="deploy" :size="44">
          <RotateCcw v-if="rollback" aria-hidden="true" />
          <Rocket v-else aria-hidden="true" />
        </CommonIconTile>
      </template>
      <template #breadcrumb>
        <CommonButton
          variant="link"
          size="xs"
          class="text-text-2 h-auto p-0 text-xs"
          data-testid="deploy.run.back"
          @click="ui.closeRun()"
        >
          <ArrowLeft class="size-3.5" aria-hidden="true" />
          {{ t('deploy.page.back', { environment }) }}
        </CommonButton>
      </template>
      <template #title>
        <span id="deploy-plan-title">{{
          rollback
            ? t('deploy.plan.titleRollback', { environment, release: plan.releaseId ?? plan.ref })
            : t('deploy.plan.title', { ref: plan.ref, environment })
        }}</span>
      </template>
      <template #status>
        <div class="mt-0.5 flex flex-wrap items-center gap-1.5">
          <EnvironmentBadge v-if="envTag" :environment="envTag" :label="environment" />
          <CommonBadge
            tone="success"
            :title="t(rollback ? 'deploy.plan.readyRollback' : 'deploy.plan.ready')"
            >{{ t(rollback ? 'deploy.plan.readyBadgeRollback' : 'deploy.plan.readyBadge') }}</CommonBadge
          >
          <CommonChip mono>{{ plan.ref }}</CommonChip>
        </div>
        <p v-if="off" class="text-text-3 mt-1 text-xs" data-testid="deploy.plan.disabledReason">{{ off }}</p>
      </template>
      <template #actions>
        <CommonButton
          variant="outline"
          :disabled-reason="busyOff"
          data-testid="deploy.plan.discard"
          @click="$emit('discard')"
        >
          {{ t('deploy.plan.discard') }}
          <ShortcutHint command-id="deploy.discardPlan" />
        </CommonButton>
        <CommonButton
          v-if="needsRefresh"
          :disabled-reason="busyOff"
          data-testid="deploy.plan.refresh"
          @click="$emit('refresh')"
          >{{ t('deploy.plan.refresh') }}</CommonButton
        >
        <CommonButton v-else :disabled-reason="off" data-testid="deploy.plan.approve" @click="approve">
          <Rocket class="size-3.5" aria-hidden="true" />
          {{
            rollback
              ? t('deploy.plan.approveRollback', { environment })
              : t('deploy.plan.approve', { environment })
          }}
        </CommonButton>
      </template>
    </CommonPageHeader>

    <CommonNotice v-if="needsRefresh" tone="needsYou" data-testid="deploy.plan.expired">{{
      t(stale ? 'deploy.plan.changed' : 'deploy.plan.expired')
    }}</CommonNotice>

    <template v-if="rollback">
      <div
        class="grid items-center gap-3 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]"
        data-testid="deploy.plan.rollbackFrom"
      >
        <CommonCard class="gap-2 px-4 py-3.5">
          <span class="text-text-3 text-xs">{{ t('deploy.live.label') }}</span>
          <span class="flex min-w-0 items-center gap-2">
            <CommonIconTile :size="30" tone="success"><Check aria-hidden="true" /></CommonIconTile>
            <span class="text-text min-w-0 truncate font-semibold">{{
              plan.previous?.releaseId ?? t('deploy.toolbar.nothingLive')
            }}</span>
            <CommonChip v-if="plan.previous?.sha" mono>{{ shortSha(plan.previous.sha) }}</CommonChip>
          </span>
        </CommonCard>
        <span
          class="bg-neutral-soft text-text-2 grid size-8 place-items-center justify-self-center rounded-full"
        >
          <ArrowRight class="size-4" aria-hidden="true" />
        </span>
        <CommonCard class="gap-2 px-4 py-3.5">
          <span class="text-text-3 text-xs">{{ t('deploy.plan.goesLive') }}</span>
          <span class="flex min-w-0 items-center gap-2">
            <CommonIconTile :size="30" applet="deploy"><Layers aria-hidden="true" /></CommonIconTile>
            <span class="text-text min-w-0 truncate font-semibold">{{
              plan.commit?.subject ?? plan.releaseId ?? plan.ref
            }}</span>
            <CommonChip v-if="plan.commit" mono>{{ shortSha(plan.commit.sha) }}</CommonChip>
          </span>
        </CommonCard>
      </div>
      <CommonCard class="px-2 py-2" data-testid="deploy.plan.happens">
        <ol class="grid gap-0.5" data-testid="deploy.plan.steps">
          <li
            v-for="(step, n) in happens"
            :key="`${step.key}-${n}`"
            class="flex min-h-[38px] items-center gap-3 rounded-[10px] px-2.5 py-1.5 text-sm"
            :data-testid="`deploy.plan.step.${step.key}`"
          >
            <span
              class="border-line-strong size-[22px] shrink-0 rounded-full border-[1.5px]"
              aria-hidden="true"
            />
            <span class="text-text-2 min-w-0 flex-1">{{ step.text }}</span>
            <CommonBadge v-if="step.key === 'switch'" tone="success" :dot="false">{{
              t('deploy.plan.instant')
            }}</CommonBadge>
          </li>
        </ol>
      </CommonCard>
    </template>
    <div v-else class="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="deploy.plan.stats">
      <CommonStatTile
        :value="commitCount"
        :label="t('deploy.plan.stat.commits', commitCount)"
        applet="deploy"
      >
        <template #icon><GitBranch aria-hidden="true" /></template>
      </CommonStatTile>
      <CommonStatTile
        :value="plan.migrations.pending.length"
        :label="t('deploy.plan.stat.migrations', plan.migrations.pending.length)"
        :tone="destructive > 0 ? 'danger' : 'neutral'"
      >
        <template #icon><Database aria-hidden="true" /></template>
        <CommonBadge v-if="destructive > 0" tone="danger">{{ t('deploy.pending.deletesData') }}</CommonBadge>
      </CommonStatTile>
      <CommonStatTile :value="build.took" :label="t('deploy.plan.stat.build')" tone="success">
        <template #icon><Clock aria-hidden="true" /></template>
        <CommonBadge v-if="build.passed" tone="success">{{ t('deploy.plan.stat.passed') }}</CommonBadge>
      </CommonStatTile>
      <CommonStatTile :value="keepReleases ?? '—'" :label="t('deploy.plan.stat.releases')" tone="neutral">
        <template #icon><RotateCcw aria-hidden="true" /></template>
      </CommonStatTile>
    </div>

    <RunServers v-if="run.servers.length > 0" :run="run" />

    <div v-if="!rollback" class="grid items-start gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
      <CommonCard class="gap-3 px-5 py-4" data-testid="deploy.plan.happens">
        <h2 id="deploy-plan-happens" class="text-text text-sm font-semibold">
          {{ t('deploy.plan.whatHappens') }}
        </h2>
        <ol class="flex flex-col" data-testid="deploy.plan.steps">
          <li
            v-for="(step, n) in happens"
            :key="`${step.key}-${n}`"
            class="relative flex gap-3 pb-5 text-sm last:pb-0"
            :data-testid="`deploy.plan.step.${step.key}`"
          >
            <span
              v-if="n < happens.length - 1"
              class="bg-line absolute top-9 bottom-0 left-[17px] w-px"
              aria-hidden="true"
            />
            <CommonIconTile :size="36" :tone="tileOf(step.key).tone" :applet="tileOf(step.key).applet">
              <component :is="tileOf(step.key).icon" aria-hidden="true" />
            </CommonIconTile>
            <div class="grid min-w-0 flex-1 gap-1.5 pt-2">
              <span class="text-text font-medium"
                ><span class="text-text-3 mr-2 font-normal tabular-nums">{{ n + 1 }}</span
                >{{ step.text }}</span
              >
              <div
                v-if="step.key === 'migrate'"
                class="grid gap-1.5 text-xs"
                data-testid="deploy.plan.migrations"
              >
                <div v-if="destructive > 0 || review" class="flex flex-wrap items-center gap-1.5">
                  <CommonBadge
                    v-if="destructive > 0"
                    tone="danger"
                    :title="t('deploy.warning.destructiveMigrations')"
                    data-testid="deploy.plan.warning.destructiveMigrations"
                    >{{ t('deploy.plan.destructive', { n: destructive }, destructive) }}</CommonBadge
                  >
                  <CommonButton
                    v-if="review && (destructive > 0 || plan.migrations.status === 'pending')"
                    variant="ghost"
                    size="xs"
                    class="text-text-2"
                    data-testid="deploy.plan.openInDatabase"
                    @click="runHandoff(review)"
                  >
                    <ExternalLink class="size-3" aria-hidden="true" />
                    {{ t('deploy.plan.openInDatabase') }}
                  </CommonButton>
                </div>
                <p v-if="destructive > 0" class="text-text-2">
                  {{ t('deploy.warning.destructiveMigrations') }}
                </p>
                <p v-if="plan.migrations.status === 'failed'" class="text-danger">
                  {{ t('deploy.plan.migrationsFailed') }}
                  <span class="font-mono" v-text="plan.migrations.error ?? ''" />
                </p>
                <p v-else-if="plan.migrations.status !== 'pending'" class="text-text-2">
                  {{ t(`deploy.plan.migrations.${plan.migrations.status}`) }}
                </p>
                <p v-if="plan.migrations.tableMissing" class="text-text-3">
                  {{ t('deploy.plan.tableMissing') }}
                </p>
                <CommonMoreFold
                  v-if="statements.length > 0"
                  :label="t('deploy.plan.sql')"
                  data-testid="deploy.plan.sql"
                >
                  <ol class="grid max-h-48 gap-0.5 overflow-auto">
                    <li
                      v-for="(statement, s) in statements"
                      :key="s"
                      class="grid grid-cols-[minmax(0,12rem)_minmax(0,1fr)_auto] items-baseline gap-3 rounded px-2 py-0.5"
                      :class="statement.flags.length > 0 ? 'bg-danger-soft' : ''"
                      :data-testid="`deploy.plan.statement.${s}`"
                    >
                      <span class="text-text-3 truncate font-mono" :title="statement.migration">{{
                        statement.migration
                      }}</span>
                      <span
                        class="text-text truncate font-mono"
                        :title="statement.sql"
                        v-text="statement.sql"
                      />
                      <span class="text-danger font-medium">{{
                        statement.flags.map((flag) => t(`deploy.flag.${flag}`)).join(', ')
                      }}</span>
                    </li>
                  </ol>
                </CommonMoreFold>
              </div>
              <span
                v-else-if="step.key === 'health' && plan.previous"
                class="text-text-2 flex flex-wrap items-center gap-1.5 text-xs"
              >
                <RotateCcw class="size-3" aria-hidden="true" />
                {{ t('deploy.plan.fallsBack') }}
                <CommonChip
                  mono
                  :title="t('deploy.plan.do.healthBack', { release: plan.previous.releaseId })"
                  >{{ shortSha(plan.previous.sha) || plan.previous.releaseId }}</CommonChip
                >
              </span>
            </div>
          </li>
        </ol>
        <p v-if="plan.serverReaches.length > 0" class="text-text-2 text-xs" data-testid="deploy.plan.reaches">
          {{ t('deploy.plan.reaches', { hosts: plan.serverReaches.join(' · ') }) }}
        </p>
      </CommonCard>

      <CommonListCard
        :title="t('deploy.plan.commitsTitle')"
        :count="commitCount"
        data-testid="deploy.plan.commits"
      >
        <template #action>
          <CommonButton
            size="xs"
            variant="ghost"
            class="text-text-2"
            :aria-expanded="showLog"
            data-testid="deploy.plan.buildLog"
            @click="showLog = !showLog"
          >
            <FileText class="size-3.5" aria-hidden="true" />
            {{ t('deploy.plan.buildLog') }}
          </CommonButton>
        </template>
        <ul v-if="plan.commits.length > 0" data-testid="deploy.plan.commitList">
          <li v-for="commit in plan.commits" :key="commit.sha">
            <CommonListRow :title="commit.subject">
              <template #lead><PersonAvatar :name="commit.author" /></template>
              <template #meta
                ><CommonChip mono>{{ shortSha(commit.sha) }}</CommonChip></template
              >
            </CommonListRow>
          </li>
          <li v-if="plan.moreCommits > 0" class="text-text-3 px-3 py-1 text-xs">
            {{ t('deploy.plan.moreCommits', { n: plan.moreCommits }, plan.moreCommits) }}
          </li>
        </ul>
        <p v-if="plan.commit" class="text-text-3 px-3 pt-1 text-xs" data-testid="deploy.plan.commit">
          {{
            t('deploy.plan.commit', {
              ref: plan.ref,
              sha: shortSha(plan.commit.sha),
              subject: plan.commit.subject,
            })
          }}
          <span v-if="!rollback && plan.previous">{{
            t('deploy.plan.since', { n: commitCount, sha: shortSha(plan.previous.sha) }, commitCount)
          }}</span>
        </p>
        <div v-if="showLog" class="grid gap-2 px-3 pt-2" data-testid="deploy.plan.log">
          <StepList :steps="run.steps" />
          <div class="flex h-72 min-h-0 flex-col"><RunLog /></div>
        </div>
      </CommonListCard>
    </div>

    <ul
      v-if="warnings.length > 0"
      class="grid justify-items-start gap-1.5"
      data-testid="deploy.plan.warnings"
    >
      <li
        v-for="warning in warnings"
        :key="warning"
        class="bg-warning-soft text-warning flex items-center gap-2 rounded-[10px] px-3 py-2 text-xs font-medium"
        :data-testid="`deploy.plan.warning.${warning}`"
      >
        <TriangleAlert class="size-3.5 shrink-0" aria-hidden="true" />
        {{ t(`deploy.warning.${warning}`) }}
      </li>
    </ul>

    <div v-if="gates.length > 0" class="grid gap-1.5 text-sm" data-testid="deploy.plan.gates">
      <h2 class="text-text-3 text-xs font-medium">{{ t('deploy.plan.gates.title') }}</h2>
      <ul class="grid gap-1">
        <li
          v-for="{ result, unmet, open } in gates"
          :key="result.gate"
          class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5"
          :data-testid="`deploy.plan.gate.${result.gate}`"
        >
          <ShieldCheck class="text-text-3 size-3.5 shrink-0" aria-hidden="true" />
          <span :class="unmet ? 'text-danger font-medium' : 'text-text-2'">{{
            unmet ? t('deploy.plan.gates.notMet') : t(`deploy.plan.gates.state.${result.state}`)
          }}</span>
          <span class="text-text-3">{{ t(`deploy.plan.gates.mode.${result.mode}`) }}</span>
          <span class="text-text-2 min-w-0 flex-1 truncate" :title="result.summary" v-text="result.summary" />
          <CommonButton
            v-if="open"
            size="xs"
            variant="ghost"
            class="shrink-0"
            :data-testid="`deploy.plan.gate.${result.gate}.open`"
            @click="runHandoff(open)"
            >{{ t('deploy.plan.gates.open') }}</CommonButton
          >
        </li>
      </ul>
      <div v-if="needsReason" class="grid gap-1 pt-1">
        <CommonLabel for="deploy-plan-override-reason">{{ t('deploy.plan.gates.reasonLabel') }}</CommonLabel>
        <CommonInput
          id="deploy-plan-override-reason"
          v-model="reason"
          maxlength="500"
          autocomplete="off"
          :placeholder="t('deploy.plan.gates.reasonPlaceholder')"
          data-testid="deploy.plan.overrideReason"
        />
      </div>
    </div>

    <CommonCollapsible v-if="plan.recipeChanged">
      <CommonCollapsibleTrigger as-child>
        <CommonButton size="xs" variant="ghost" class="text-text-2" data-testid="deploy.plan.recipeChanged">
          {{ t('deploy.plan.recipeChanged') }}
          <ChevronDown class="size-3" aria-hidden="true" />
        </CommonButton>
      </CommonCollapsibleTrigger>
      <CommonCollapsibleContent>
        <pre
          class="bg-surface-2 max-h-48 overflow-auto rounded p-2 font-mono text-xs"
          v-text="plan.recipeChanged.diff"
        />
      </CommonCollapsibleContent>
    </CommonCollapsible>

    <p
      class="bg-warning-soft text-warning inline-flex items-center gap-2 self-start rounded-[10px] px-3 py-2 text-xs font-medium"
      data-testid="deploy.plan.footer"
    >
      <ShieldCheck class="size-3.5 shrink-0" aria-hidden="true" />
      <span data-testid="deploy.plan.rung">{{
        t('deploy.plan.rung', { rung: t(`deploy.rung.${plan.rung.rung}`), source: rungSource })
      }}</span>
    </p>
  </section>
</template>

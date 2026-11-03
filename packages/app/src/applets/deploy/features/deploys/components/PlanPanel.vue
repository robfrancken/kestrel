<script setup lang="ts">
import type { DeployRun } from '@suite/contracts';
import { ChevronDown, Database, ShieldCheck } from '@lucide/vue';
import {
  CommonButton,
  CommonCollapsible,
  CommonCollapsibleContent,
  CommonCollapsibleTrigger,
  CommonInput,
  CommonLabel,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import {
  available,
  gateHandoff,
  linkedConnections,
  runHandoff,
  sqlReviewHandoff,
} from '../composables/handoffs';
import { orderedStatements, planThen, planWarnings, shortSha } from '../composables/view';

// The plan (deploy applet design §4.1 "Plan panel", §3.6): what going live will do, while the run waits for approval.
// The commit and the commits since the live release, the migrations' SQL with the destructive statements first, the
// steps still to run, the hosts the server will reach and the rung. Deploy to … approves exactly this plan (its hash);
// past its expiry, or once the core says it changed, Refresh plan takes its place. SQL and the preview's error are the
// server's own text: shown as text, never logged. Open in {applet.database} (deploy Phase 2 plan §3.8, workflow 8) shows
// the migrations' SQL in database's read-only review, on the environment's linked connection; it is hidden while that
// command isn't registered or the environment has no linked connection. The release gates (WP 15.8) show one row per
// result with Open in {applet.review}; their summaries are GitHub-derived text, shown as text. A required gate that isn't
// met (the core's `gateNotMet`) asks why before Deploy to … can approve, and the reason goes to the timeline.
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

const plan = computed(() => props.run.plan);
const rollback = computed(() => plan.value.kind === 'rollback');
const statements = computed(() => orderedStatements(plan.value.migrations));
const destructive = computed(() => statements.value.filter((s) => s.flags.length > 0).length);
const then = computed(() =>
  planThen(plan.value.steps)
    .map((step) =>
      step.n === undefined
        ? t(`deploy.step.${step.key}`, { n: 0 })
        : t(`deploy.plan.then.${step.key}`, { n: step.n }, step.n),
    )
    .join(' · '),
);
const expired = computed(() => props.now > Date.parse(plan.value.expiresAt));
const needsRefresh = computed(() => expired.value || props.stale);
const blocked = computed(() => plan.value.rung.rung === 'block');
const rungSource = computed(() => {
  const { source, team } = plan.value.rung;
  return source === 'team' && team
    ? t('deploy.rungSource.teamOf', { project: team.projectName, environment: team.environmentKey })
    : t(`deploy.rungSource.${source}`);
});
const warnings = computed(() => planWarnings(plan.value));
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
    class="border-line bg-surface-1 grid shrink-0 gap-2 rounded-[var(--suite-radius-card)] border px-3 py-2.5 text-xs"
    aria-labelledby="deploy-plan-title"
    data-testid="deploy.plan"
  >
    <h3 id="deploy-plan-title" class="text-text text-sm font-semibold">
      {{
        rollback
          ? t('deploy.plan.titleRollback', { environment, release: plan.releaseId ?? plan.ref })
          : t('deploy.plan.title', { environment })
      }}
    </h3>

    <CommonCollapsible v-if="plan.commit">
      <div class="flex min-w-0 items-center gap-2">
        <span class="text-text-2 min-w-0 truncate" data-testid="deploy.plan.commit">{{
          t('deploy.plan.commit', {
            ref: plan.ref,
            sha: shortSha(plan.commit.sha),
            subject: plan.commit.subject,
          })
        }}</span>
        <span v-if="!rollback && plan.previous" class="text-text-3 shrink-0">{{
          t('deploy.plan.since', { n: commitCount, sha: shortSha(plan.previous.sha) }, commitCount)
        }}</span>
        <CommonCollapsibleTrigger v-if="plan.commits.length > 0" as-child>
          <CommonButton size="xs" variant="ghost" class="ml-auto shrink-0" data-testid="deploy.plan.commits">
            {{ t('deploy.plan.commits') }}
            <ChevronDown class="size-3" aria-hidden="true" />
          </CommonButton>
        </CommonCollapsibleTrigger>
      </div>
      <CommonCollapsibleContent>
        <ul class="grid gap-0.5 py-1 pl-2" data-testid="deploy.plan.commitList">
          <li v-for="commit in plan.commits" :key="commit.sha" class="text-text-2 truncate">
            <span class="font-mono">{{ shortSha(commit.sha) }}</span> {{ commit.subject }}
            <span class="text-text-3">{{ t('deploy.plan.by', { author: commit.author }) }}</span>
          </li>
          <li v-if="plan.moreCommits > 0" class="text-text-3">
            {{ t('deploy.plan.moreCommits', { n: plan.moreCommits }, plan.moreCommits) }}
          </li>
        </ul>
      </CommonCollapsibleContent>
    </CommonCollapsible>

    <div class="grid gap-1" data-testid="deploy.plan.migrations">
      <div v-if="plan.migrations.status === 'pending'" class="flex min-w-0 items-center gap-2">
        <p class="text-text min-w-0">
          {{
            t(
              'deploy.plan.migrationsPending',
              { n: plan.migrations.pending.length },
              plan.migrations.pending.length,
            )
          }}
          <span v-if="destructive > 0" class="text-danger font-medium">{{
            t('deploy.plan.destructive', { n: destructive }, destructive)
          }}</span>
        </p>
        <CommonButton
          v-if="review"
          size="xs"
          variant="ghost"
          class="ml-auto shrink-0"
          data-testid="deploy.plan.openInDatabase"
          @click="runHandoff(review)"
        >
          <Database aria-hidden="true" />
          {{ t('deploy.plan.openInDatabase') }}
        </CommonButton>
      </div>
      <p v-else-if="plan.migrations.status === 'failed'" class="text-danger">
        {{ t('deploy.plan.migrationsFailed') }}
        <span class="font-mono" v-text="plan.migrations.error ?? ''" />
      </p>
      <p v-else class="text-text-2">{{ t(`deploy.plan.migrations.${plan.migrations.status}`) }}</p>
      <p v-if="plan.migrations.tableMissing" class="text-text-3">{{ t('deploy.plan.tableMissing') }}</p>
      <ol v-if="statements.length > 0" class="grid max-h-48 gap-0.5 overflow-auto">
        <li
          v-for="(statement, n) in statements"
          :key="n"
          class="grid grid-cols-[minmax(0,12rem)_minmax(0,1fr)_auto] items-baseline gap-3 rounded px-2 py-0.5"
          :class="statement.flags.length > 0 ? 'bg-danger-soft' : ''"
          :data-testid="`deploy.plan.statement.${n}`"
        >
          <span class="text-text-3 truncate font-mono" :title="statement.migration">{{
            statement.migration
          }}</span>
          <span class="text-text truncate font-mono" :title="statement.sql" v-text="statement.sql" />
          <span class="text-danger font-medium">{{
            statement.flags.map((flag) => t(`deploy.flag.${flag}`)).join(', ')
          }}</span>
        </li>
      </ol>
    </div>

    <ul v-if="warnings.length > 0" class="text-warning grid gap-0.5" data-testid="deploy.plan.warnings">
      <li v-for="warning in warnings" :key="warning" :data-testid="`deploy.plan.warning.${warning}`">
        {{ t(`deploy.warning.${warning}`) }}
      </li>
    </ul>

    <div v-if="gates.length > 0" class="grid gap-1" data-testid="deploy.plan.gates">
      <p class="text-text font-medium">{{ t('deploy.plan.gates.title') }}</p>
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
        <CommonButton
          size="xs"
          variant="ghost"
          class="justify-self-start"
          data-testid="deploy.plan.recipeChanged"
        >
          {{ t('deploy.plan.recipeChanged') }}
          <ChevronDown class="size-3" aria-hidden="true" />
        </CommonButton>
      </CommonCollapsibleTrigger>
      <CommonCollapsibleContent>
        <pre
          class="bg-surface-2 max-h-48 overflow-auto rounded p-2 font-mono"
          v-text="plan.recipeChanged.diff"
        />
      </CommonCollapsibleContent>
    </CommonCollapsible>

    <p class="text-text-2" data-testid="deploy.plan.then">{{ t('deploy.plan.thenLine', { steps: then }) }}</p>
    <p v-if="plan.serverReaches.length > 0" class="text-text-2" data-testid="deploy.plan.reaches">
      {{ t('deploy.plan.reaches', { hosts: plan.serverReaches.join(' · ') }) }}
    </p>

    <div class="flex flex-wrap items-center gap-2 pt-1">
      <span class="text-text-2" data-testid="deploy.plan.rung">{{
        t('deploy.plan.rung', { rung: t(`deploy.rung.${plan.rung.rung}`), source: rungSource })
      }}</span>
      <span v-if="needsRefresh" class="text-warning" data-testid="deploy.plan.expired">{{
        t(stale ? 'deploy.plan.changed' : 'deploy.plan.expired')
      }}</span>
      <span class="ml-auto flex items-center gap-1.5">
        <CommonButton
          size="sm"
          variant="outline"
          :disabled-reason="busyOff"
          data-testid="deploy.plan.discard"
          @click="$emit('discard')"
          >{{ t('deploy.plan.discard') }}</CommonButton
        >
        <CommonButton
          v-if="needsRefresh"
          size="sm"
          :disabled-reason="busyOff"
          data-testid="deploy.plan.refresh"
          @click="$emit('refresh')"
          >{{ t('deploy.plan.refresh') }}</CommonButton
        >
        <CommonButton
          v-else
          size="sm"
          :disabled-reason="off"
          data-testid="deploy.plan.approve"
          @click="approve"
          >{{
            rollback
              ? t('deploy.plan.approveRollback', { environment })
              : t('deploy.plan.approve', { environment })
          }}</CommonButton
        >
      </span>
    </div>
    <p v-if="off" class="text-text-3 justify-self-end" data-testid="deploy.plan.disabledReason">{{ off }}</p>
  </section>
</template>

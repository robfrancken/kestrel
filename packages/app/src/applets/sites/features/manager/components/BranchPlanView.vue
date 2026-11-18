<script setup lang="ts">
import type { BranchPlan } from '@suite/contracts';
import { CircleAlert, Globe } from '@lucide/vue';
import { CommonInput, CommonLabel, CommonMoreFold } from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { I18nT, useI18n } from 'vue-i18n';

import SqlPreview from '#app/shared/components/SqlPreview.vue';
import { envRow, planIsUntrusted, sqlDialect, stepTitle, warningKey } from '../composables/branch';
import { commandLine } from '../composables/view';
import { useBranchStore } from '../stores/branch';

// A branch plan as the core sent it (local sites design §9.2, §11.1; UI-6 board "OutBranch"): where a new branch
// site will open, the warnings, and the typed text a dirty worktree's remove asks for stay in view; the worktree, the
// commit, each step with its command as text and a "reaches the network" mark, the `.env` changes (a masked one shows
// no value at all) and the SQL statements fold under "What it will do". Everything here is text from the core or from
// a pull request: it renders as text, never HTML, and nothing is built or copied.
const props = defineProps<{ plan: BranchPlan }>();
const { t } = useI18n();
const branch = useBranchStore();

const SECTION = 'text-text-3 text-caption font-medium tracking-wide uppercase';
const open = shallowRef(false);

const head = computed(() =>
  props.plan.head.sha === null
    ? t('sites.branch.plan.headFetched', { ref: props.plan.head.ref })
    : t('sites.branch.plan.headAt', { ref: props.plan.head.ref, sha: props.plan.head.sha.slice(0, 7) }),
);
const statements = computed(() => props.plan.database?.statements.join(';\n') ?? '');
const values = computed(() => ({ author: props.plan.pullRequest?.author ?? '' }));
const envRows = computed(() => {
  const untrusted = planIsUntrusted(props.plan);
  return props.plan.env.map((row) => ({ key: row.key, shown: envRow(row, untrusted) }));
});
</script>

<template>
  <div class="grid min-w-0 gap-4" data-testid="sites.branch.plan">
    <p
      v-if="plan.kind === 'create'"
      class="bg-surface-2 text-text-2 rounded-[10px] px-3.5 py-3 text-sm"
      data-testid="sites.branch.opensAt"
    >
      <I18nT keypath="sites.branch.opensAt" tag="span" scope="global">
        <template #url>
          <span class="text-text font-mono text-xs break-all">{{ plan.site.url }}</span>
        </template>
      </I18nT>
    </p>

    <section v-if="plan.warnings.length > 0" class="grid gap-1" :aria-label="t('sites.branch.plan.warnings')">
      <h3 :class="SECTION">{{ t('sites.branch.plan.warnings') }}</h3>
      <ul class="grid gap-1 text-xs">
        <li
          v-for="warning in plan.warnings"
          :key="warning"
          class="flex items-start gap-2"
          :data-testid="`sites.branch.plan.warning.${warning}`"
        >
          <CircleAlert class="text-warning mt-px size-3.5 shrink-0" aria-hidden="true" />
          <span class="text-text-2 min-w-0 break-words">{{
            t(`sites.branch.warning.${warningKey(warning, plan)}`, values)
          }}</span>
        </li>
      </ul>
    </section>

    <CommonMoreFold
      v-model:open="open"
      :label="t('sites.branch.plan.more')"
      data-testid="sites.branch.plan.more"
    >
      <div class="grid min-w-0 gap-4">
        <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
          <dt class="text-text-3">{{ t('sites.branch.plan.url') }}</dt>
          <dd class="truncate font-mono" :title="plan.site.url" data-testid="sites.branch.plan.url">
            {{ plan.site.url }}
          </dd>
          <dt class="text-text-3">{{ t('sites.branch.plan.worktree') }}</dt>
          <dd
            class="truncate font-mono"
            :title="plan.site.worktreePath"
            data-testid="sites.branch.plan.worktree"
          >
            {{ plan.site.worktreePath }}
          </dd>
          <dt class="text-text-3">{{ t('sites.branch.plan.head') }}</dt>
          <dd
            class="truncate font-mono"
            :title="plan.head.sha ?? plan.head.ref"
            data-testid="sites.branch.plan.head"
          >
            {{ head }}
          </dd>
        </dl>
        <section class="grid gap-1" :aria-label="t('sites.branch.plan.steps')">
          <h3 :class="SECTION">{{ t('sites.branch.plan.steps') }}</h3>
          <ol class="divide-line-faint grid divide-y">
            <li
              v-for="step in plan.steps"
              :key="step.id"
              class="grid min-w-0 gap-0.5 py-1.5 text-xs"
              :data-testid="`sites.branch.plan.step.${step.id}`"
            >
              <span class="flex min-w-0 items-center gap-2">
                <span class="text-text min-w-0 truncate">{{ stepTitle(step, plan.kind, t) }}</span>
                <span
                  v-if="step.network"
                  class="text-text-3 ml-auto inline-flex shrink-0 items-center gap-1"
                  :data-testid="`sites.branch.plan.step.${step.id}.network`"
                >
                  <Globe class="size-3" aria-hidden="true" />
                  {{ t('sites.branch.plan.network') }}
                </span>
              </span>
              <code v-if="step.argv" class="text-text-2 min-w-0 font-mono break-all whitespace-pre-wrap">{{
                commandLine(step.argv, null)
              }}</code>
            </li>
          </ol>
        </section>

        <section v-if="envRows.length > 0" class="grid gap-1" :aria-label="t('sites.branch.plan.env')">
          <h3 :class="SECTION">{{ t('sites.branch.plan.env') }}</h3>
          <ul class="grid gap-0.5 font-mono text-xs">
            <li
              v-for="{ key, shown } in envRows"
              :key="key"
              class="flex min-w-0 flex-wrap items-baseline gap-x-2"
              :data-testid="`sites.branch.plan.env.${key}`"
            >
              <span class="text-text">{{ key }}</span>
              <span v-if="shown.kind === 'masked'" class="text-text-3">
                <span aria-hidden="true">{{ t('sites.branch.plan.masked') }}</span>
                <span class="sr-only">{{ t('sites.branch.plan.maskedLabel') }}</span>
              </span>
              <span v-else-if="shown.kind === 'generated'" class="text-text-3">
                {{ t('sites.branch.plan.generated') }}
              </span>
              <span v-else-if="shown.kind === 'removed'" class="text-text-3 min-w-0 break-all">
                <s>{{ shown.from }}</s> {{ t('sites.branch.plan.removed') }}
              </span>
              <span v-else-if="shown.kind === 'added'" class="text-text-2 min-w-0 break-all">{{
                shown.to
              }}</span>
              <span v-else class="text-text-2 min-w-0 break-all">
                <span class="text-text-3">{{ shown.from }}</span>
                {{ t('sites.branch.plan.to') }}
                {{ shown.to }}
              </span>
            </li>
          </ul>
        </section>

        <section v-if="plan.database && plan.database.statements.length > 0" class="grid gap-1">
          <h3 :class="SECTION">{{ t('sites.branch.plan.sql', { name: plan.database.name }) }}</h3>
          <SqlPreview
            :sql="statements"
            :dialect="sqlDialect(plan.database.engine)"
            :label="t('sites.branch.plan.sql', { name: plan.database.name })"
            test-id="sites.branch.plan.sql"
          />
        </section>
      </div>
    </CommonMoreFold>

    <p v-if="plan.kind === 'remove'" class="text-text-2 text-xs" data-testid="sites.branch.plan.keepsBranch">
      {{ t('sites.branch.plan.keepsBranch', { name: plan.site.name }) }}
    </p>

    <div v-if="plan.approval.typedText !== null" class="grid gap-1">
      <CommonLabel for="sites-branch-typed">{{
        t('sites.branch.typed', { text: plan.approval.typedText })
      }}</CommonLabel>
      <CommonInput
        id="sites-branch-typed"
        v-model="branch.typed"
        autocomplete="off"
        spellcheck="false"
        class="font-mono"
        :placeholder="plan.approval.typedText"
        data-testid="sites.branch.typed"
      />
    </div>
  </div>
</template>

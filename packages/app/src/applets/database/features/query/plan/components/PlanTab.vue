<script setup lang="ts">
import { PanelRightOpen } from '@lucide/vue';
import type { ExplainExportFormat, ExplainNode, ObjectRef } from '@suite/contracts';
import { CommonButton, CommonNotice, CommonSpinner } from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { useShell, useShellInternal } from '#app/shell/use-shell';
import type { QueryTab } from '#app/applets/database/features/query/composables/tab-controller';
import { savePlan } from '../export';
import {
  costliest,
  findNode,
  highlightsByNode,
  measureOf,
  planJson,
  relationName,
  type PlanLayout,
  type PlanView,
  type WidthBy,
} from '../model';
import PlanDetails from './PlanDetails.vue';
import PlanFlame from './PlanFlame.vue';
import PlanRaw from './PlanRaw.vue';
import PlanStats from './PlanStats.vue';
import PlanToolbar from './PlanToolbar.vue';
import PlanTree from './PlanTree.vue';

// The Plan sub-tab (WP 5.9 plan §2.5): the plan of the tab's last explain, or why there is none. The view, the
// selected step and the details panel live here, not in the tab: a new plan starts at its root. UI-15 (board
// NebPlan): one notice says in words where the time goes (and, for a full scan, what would help), with "Ask AI why"
// (WP 5.17) while the assistant's command is enabled, so never while AI is off.
const props = defineProps<{ tab: QueryTab }>();
const { t } = useI18n();
const shell = useShell();
const settings = props.tab.deps.settings;

const state = computed(() => props.tab.plan.value);
const plan = computed(() => state.value?.plan ?? null);
const view = shallowRef<PlanView>('diagram');
const detailsOpen = shallowRef(true);
const selected = shallowRef<string | null>(null);
watch(plan, (value) => (selected.value = value?.root.id ?? null), { immediate: true });

const selectedNode = computed(() => (plan.value ? findNode(plan.value.root, selected.value) : null));
const highlights = computed(() =>
  plan.value && selected.value ? (highlightsByNode(plan.value).get(selected.value) ?? []) : [],
);
const canAnalyze = computed(
  () =>
    props.tab.deps.connections.infos[props.tab.connectionId]?.capabilities.features?.includes(
      'explainAnalyze',
    ) ?? false,
);
const canOpenTable = computed(() => shell.commands.exists('tableBrowser.open'));
const layout = computed(() => settings.settings['explain.layout']);
const widthBy = computed(() => settings.settings['explain.widthBy']);

const commands = useShellInternal().commands;
const canAskAi = computed(() => commands.enabled('ai.explainPlan'));
const whySlow = (): void => void shell.commands.execute('ai.explainPlan').catch(() => undefined);
const percent = new Intl.NumberFormat(undefined, { style: 'percent' });
const notice = computed(() => {
  const current = plan.value;
  const top = current ? costliest(current, widthBy.value) : null;
  if (!current || !top) return null;
  const by = measureOf(current, widthBy.value);
  const share = percent.format(top.share);
  const table = relationName(top.node.relation);
  if (top.node.fullScan && table)
    return t(by === 'time' ? 'query.plan.notice.scanTime' : 'query.plan.notice.scanCost', { share, table });
  const step = table ? t('query.plan.notice.step', { type: top.node.type, table }) : top.node.type;
  return t(by === 'time' ? 'query.plan.notice.time' : 'query.plan.notice.cost', { share, step });
});

/** ANALYZE of the statement on show, wherever the cursor is now. */
function analyze(): void {
  const current = state.value;
  if (current)
    void props.tab.planFlow.explain({
      analyze: true,
      statement: { sql: current.sql, offset: current.sqlOffset },
    });
}

async function copyText(text: string): Promise<void> {
  await shell.platform.clipboard.writeText(text);
  shell.toasts.show({ kind: 'success', title: t('query.plan.copy.done') });
}

function copy(what: 'json' | 'raw'): void {
  if (plan.value) void copyText(what === 'json' ? planJson(plan.value) : plan.value.raw.text);
}

/** One step, without the steps under it. */
function copyNode(node: ExplainNode): void {
  void copyText(JSON.stringify({ ...node, children: undefined }, null, 2));
}

function exportPlan(format: ExplainExportFormat): void {
  if (plan.value) void savePlan(shell, plan.value, format, widthBy.value);
}

const openTable = (ref: ObjectRef): void =>
  void shell.commands.execute('tableBrowser.open', { ref }).catch(() => undefined);

const setLayout = (value: PlanLayout): void =>
  void settings.set('explain.layout', value).catch(() => undefined);
const setWidthBy = (value: WidthBy): void =>
  void settings.set('explain.widthBy', value).catch(() => undefined);
</script>

<template>
  <!-- The plan keeps room for a few steps: a results pane too short for them scrolls the tab instead. -->
  <div class="flex h-full min-h-0 flex-col overflow-y-auto" data-testid="query.plan.root">
    <div
      v-if="state?.status === 'running'"
      class="text-text-2 flex items-center gap-2 p-3 text-sm"
      data-testid="query.plan.running"
    >
      <CommonSpinner class="size-3.5" aria-hidden="true" />
      <span role="status">{{ t(state.analyze ? 'query.plan.analyzing' : 'query.plan.planning') }}</span>
    </div>
    <div
      v-else-if="state?.status === 'failed' && state.error"
      class="grid gap-2 p-3"
      data-testid="query.plan.error"
    >
      <ErrorBlock :error="state.error" :title="t('query.plan.failed')" />
    </div>
    <p
      v-else-if="state?.status === 'cancelled'"
      class="text-text-2 p-3 text-sm"
      data-testid="query.plan.cancelled"
    >
      {{ t('query.plan.cancelled') }}
    </p>
    <template v-else-if="plan">
      <PlanToolbar
        :plan="plan"
        :view="view"
        :layout="layout"
        :width-by="widthBy"
        :can-analyze="canAnalyze"
        :running="tab.running.value"
        @view="(value) => (view = value)"
        @layout="setLayout"
        @width-by="setWidthBy"
        @analyze="analyze"
        @copy="copy"
        @export="exportPlan"
      />
      <CommonNotice v-if="notice" tone="needsYou" class="mx-4 mb-2 shrink-0" data-testid="query.plan.notice">
        {{ notice }}
        <template v-if="canAskAi" #action>
          <CommonButton variant="outline" data-testid="query.plan.toolbar.whySlow" @click="whySlow">
            {{ t('query.plan.toolbar.whySlow') }}
          </CommonButton>
        </template>
      </CommonNotice>
      <p
        v-if="plan.truncated"
        role="note"
        class="text-text-2 mx-4 mb-2 shrink-0 text-sm"
        data-testid="query.plan.truncated"
      >
        {{ t('query.plan.truncated') }}
      </p>
      <div class="flex min-h-40 flex-1">
        <div v-if="view === 'raw'" class="flex min-w-0 flex-1 flex-col">
          <PlanRaw :plan="plan" class="h-full" />
        </div>
        <div v-else-if="view === 'byType' || view === 'byTable'" class="flex min-w-0 flex-1 flex-col">
          <PlanStats :plan="plan" :by="view" />
        </div>
        <template v-else>
          <div class="flex min-w-0 flex-1 flex-col">
            <PlanFlame
              v-if="layout === 'flame'"
              :plan="plan"
              :width-by="widthBy"
              :selected="selected"
              @select="(id) => (selected = id)"
            />
            <PlanTree
              v-else
              :plan="plan"
              :width-by="widthBy"
              :selected="selected"
              :can-open-table="canOpenTable"
              @select="(id) => (selected = id)"
              @copy-node="copyNode"
              @open-table="openTable"
            />
          </div>
          <PlanDetails
            v-if="detailsOpen"
            :node="selectedNode"
            :highlights="highlights"
            :can-open-table="canOpenTable"
            @collapse="detailsOpen = false"
            @open-table="openTable"
          />
          <div v-else class="border-line shrink-0 border-l p-1">
            <CommonButton
              variant="ghost"
              size="icon-xs"
              :aria-label="t('query.plan.details.expand')"
              :title="t('query.plan.details.expand')"
              data-testid="query.plan.details.expand"
              @click="detailsOpen = true"
            >
              <PanelRightOpen class="size-3.5" aria-hidden="true" />
            </CommonButton>
          </div>
        </template>
      </div>
    </template>
  </div>
</template>

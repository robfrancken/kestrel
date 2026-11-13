<script setup lang="ts">
import { MoreHorizontal } from '@lucide/vue';
import { EXPLAIN_EXPORT_FORMATS, type ExplainExportFormat, type ExplainPlan } from '@suite/contracts';
import {
  CommonButton,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuLabel,
  CommonDropdownMenuRadioGroup,
  CommonDropdownMenuRadioItem,
  CommonDropdownMenuSeparator,
  CommonDropdownMenuTrigger,
  CommonStatusLine,
  CommonToggleGroup,
  CommonToggleGroupItem,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatMs, nodeCount, type PlanLayout, type PlanView, type WidthBy } from '../model';

// The plan's header line (WP 5.9 plan §2.5; UI-15, board NebPlan): how it was measured, in words ("Measured: 61.5 ms
// in total · 4 steps"), the Plan / Text switch (the plan as steps, or the engine's own text), Run and time it
// (ANALYZE) where the driver has it, and a ··· menu with the statistics by step type or by table, the diagram's
// layout and what its bars measure (both settings), Copy and Export. "Ask AI why" sits on the plan's notice.

const props = defineProps<{
  plan: ExplainPlan;
  view: PlanView;
  layout: PlanLayout;
  widthBy: WidthBy;
  canAnalyze: boolean;
  running: boolean;
}>();
const emit = defineEmits<{
  view: [value: PlanView];
  layout: [value: PlanLayout];
  widthBy: [value: WidthBy];
  analyze: [];
  copy: [what: 'json' | 'raw'];
  export: [format: ExplainExportFormat];
}>();
const { t } = useI18n();

const steps = computed(() => nodeCount(props.plan.root));
// UI clarity: why Run and time it is disabled, or null when it isn't.
const analyzeBlocked = computed(() => (props.running ? t('query.plan.toolbar.analyzeBlocked') : null));
const SWITCH: PlanView[] = ['diagram', 'raw'];
const STATS: PlanView[] = ['byType', 'byTable'];
const LAYOUTS: PlanLayout[] = ['tree', 'flame'];
const MEASURES: WidthBy[] = ['time', 'cost'];

/** A single-choice toggle group can be cleared by clicking its value again: that keeps the value. */
function pick<T extends string>(values: readonly T[], value: unknown, apply: (value: T) => void): void {
  if (typeof value === 'string' && (values as readonly string[]).includes(value)) apply(value as T);
}
</script>

<template>
  <div
    class="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2"
    role="toolbar"
    :aria-label="t('query.plan.toolbar.label')"
    data-testid="query.plan.toolbar"
  >
    <CommonStatusLine class="tabular-nums" data-testid="query.plan.summary">
      <template v-if="plan.analyzed && plan.executionMs !== null">{{
        t('query.plan.summary.measured', { ms: formatMs(plan.executionMs) })
      }}</template>
      <template v-else>{{
        t(plan.analyzed ? 'query.plan.summary.analyzed' : 'query.plan.summary.planned')
      }}</template>
      {{ t('query.results.separator') }} {{ t('query.plan.summary.steps', { n: steps }, steps) }}
    </CommonStatusLine>

    <div class="ml-auto flex flex-wrap items-center gap-2">
      <CommonToggleGroup
        type="single"
        variant="outline"
        :model-value="view"
        :aria-label="t('query.plan.view.label')"
        data-testid="query.plan.view"
        @update:model-value="(value) => pick(SWITCH, value, (v) => emit('view', v))"
      >
        <CommonToggleGroupItem
          v-for="value in SWITCH"
          :key="value"
          :value="value"
          class="px-3"
          :data-testid="`query.plan.view.${value}`"
          >{{ t(`query.plan.view.${value}`) }}</CommonToggleGroupItem
        >
      </CommonToggleGroup>
      <CommonButton
        v-if="canAnalyze"
        variant="secondary"
        :disabled-reason="analyzeBlocked"
        :title="analyzeBlocked ? undefined : t('query.plan.toolbar.analyzeHelp')"
        data-testid="query.plan.toolbar.analyze"
        @click="emit('analyze')"
      >
        {{ t('query.plan.toolbar.analyze') }}
      </CommonButton>
      <CommonDropdownMenu>
        <CommonDropdownMenuTrigger as-child>
          <CommonButton
            variant="ghost"
            size="icon-sm"
            :aria-label="t('query.plan.toolbar.more')"
            data-testid="query.plan.toolbar.more"
          >
            <MoreHorizontal aria-hidden="true" />
          </CommonButton>
        </CommonDropdownMenuTrigger>
        <CommonDropdownMenuContent align="end" class="min-w-56" data-testid="query.plan.menu">
          <CommonDropdownMenuItem
            v-for="value in STATS"
            :key="value"
            :data-testid="`query.plan.view.${value}`"
            @select="emit('view', value)"
            >{{ t(`query.plan.view.${value}`) }}</CommonDropdownMenuItem
          >
          <template v-if="view === 'diagram'">
            <CommonDropdownMenuSeparator />
            <CommonDropdownMenuLabel>{{ t('query.plan.toolbar.layout') }}</CommonDropdownMenuLabel>
            <CommonDropdownMenuRadioGroup
              :model-value="layout"
              data-testid="query.plan.toolbar.layout"
              @update:model-value="(value) => pick(LAYOUTS, value, (v) => emit('layout', v))"
            >
              <CommonDropdownMenuRadioItem
                v-for="value in LAYOUTS"
                :key="value"
                :value="value"
                :data-testid="`query.plan.toolbar.layout.${value}`"
                >{{ t(`query.plan.layout.${value}`) }}</CommonDropdownMenuRadioItem
              >
            </CommonDropdownMenuRadioGroup>
            <CommonDropdownMenuLabel>{{ t('query.plan.toolbar.widthBy') }}</CommonDropdownMenuLabel>
            <CommonDropdownMenuRadioGroup
              :model-value="widthBy"
              data-testid="query.plan.toolbar.widthBy"
              @update:model-value="(value) => pick(MEASURES, value, (v) => emit('widthBy', v))"
            >
              <CommonDropdownMenuRadioItem
                v-for="value in MEASURES"
                :key="value"
                :value="value"
                :data-testid="`query.plan.toolbar.widthBy.${value}`"
                >{{ t(`query.plan.widthBy.${value}`) }}</CommonDropdownMenuRadioItem
              >
            </CommonDropdownMenuRadioGroup>
          </template>
          <CommonDropdownMenuSeparator />
          <CommonDropdownMenuItem data-testid="query.plan.copy.json" @select="emit('copy', 'json')">{{
            t('query.plan.copy.json')
          }}</CommonDropdownMenuItem>
          <CommonDropdownMenuItem data-testid="query.plan.copy.raw" @select="emit('copy', 'raw')">{{
            t('query.plan.copy.raw')
          }}</CommonDropdownMenuItem>
          <CommonDropdownMenuSeparator />
          <CommonDropdownMenuItem
            v-for="format in EXPLAIN_EXPORT_FORMATS"
            :key="format"
            :data-testid="`query.plan.export.${format}`"
            @select="emit('export', format)"
            >{{ t(`query.plan.export.${format}`) }}</CommonDropdownMenuItem
          >
        </CommonDropdownMenuContent>
      </CommonDropdownMenu>
    </div>
  </div>
</template>

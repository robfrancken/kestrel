<script setup lang="ts">
import type { ExplainPlan } from '@suite/contracts';
import {
  CommonTable,
  CommonTableBody,
  CommonTableCell,
  CommonTableHead,
  CommonTableHeader,
  CommonTableRow,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatCount } from '#app/applets/database/features/query/composables/display';
import { formatMs, relationName } from '../model';
import { byNodeType, byTable } from '../stats';

// The plan's statistics (WP 5.9 plan Task F2b): per step type or per table, the slowest first. Names are the
// database's text, shown as text.
const props = defineProps<{ plan: ExplainPlan; by: 'byType' | 'byTable' }>();
const { t } = useI18n();

const types = computed(() => (props.by === 'byType' ? byNodeType(props.plan) : []));
const tables = computed(() => (props.by === 'byTable' ? byTable(props.plan) : []));

const dash = '—';
const ms = (value: number | null): string => (value === null ? dash : formatMs(value));
const count = (value: number | null): string => (value === null ? dash : formatCount(value));
const percent = (share: number): string => `${Math.round(share * 100)}%`;
const NUMBER = 'text-right font-mono tabular-nums';
</script>

<template>
  <div class="min-h-0 flex-1 overflow-auto px-3 py-2 text-xs" :data-testid="`query.plan.stats.${by}`">
    <CommonTable v-if="by === 'byType'">
      <CommonTableHeader>
        <CommonTableRow>
          <CommonTableHead>{{ t('query.plan.stats.byType.type') }}</CommonTableHead>
          <CommonTableHead :class="NUMBER">{{ t('query.plan.stats.byType.count') }}</CommonTableHead>
          <CommonTableHead :class="NUMBER">{{ t('query.plan.stats.selfTime') }}</CommonTableHead>
          <CommonTableHead :class="NUMBER">{{ t('query.plan.stats.byType.share') }}</CommonTableHead>
        </CommonTableRow>
      </CommonTableHeader>
      <CommonTableBody>
        <CommonTableRow
          v-for="(stat, index) in types"
          :key="stat.type"
          :data-testid="`query.plan.stats.row.${index}`"
        >
          <CommonTableCell class="max-w-96 truncate" :title="stat.type">{{ stat.type }}</CommonTableCell>
          <CommonTableCell :class="NUMBER">{{ formatCount(stat.count) }}</CommonTableCell>
          <CommonTableCell :class="NUMBER">{{ ms(stat.selfMs) }}</CommonTableCell>
          <CommonTableCell :class="NUMBER">{{ percent(stat.share) }}</CommonTableCell>
        </CommonTableRow>
      </CommonTableBody>
    </CommonTable>
    <template v-else>
      <p v-if="tables.length === 0" class="text-text-3 p-2">{{ t('query.plan.stats.byTable.empty') }}</p>
      <CommonTable v-else>
        <CommonTableHeader>
          <CommonTableRow>
            <CommonTableHead>{{ t('query.plan.stats.byTable.table') }}</CommonTableHead>
            <CommonTableHead :class="NUMBER">{{ t('query.plan.stats.byTable.scans') }}</CommonTableHead>
            <CommonTableHead :class="NUMBER">{{ t('query.plan.stats.byTable.fullScans') }}</CommonTableHead>
            <CommonTableHead :class="NUMBER">{{ t('query.plan.stats.selfTime') }}</CommonTableHead>
            <CommonTableHead :class="NUMBER">{{ t('query.plan.stats.byTable.rows') }}</CommonTableHead>
          </CommonTableRow>
        </CommonTableHeader>
        <CommonTableBody>
          <CommonTableRow
            v-for="(stat, index) in tables"
            :key="index"
            :data-testid="`query.plan.stats.row.${index}`"
          >
            <CommonTableCell class="max-w-96 truncate" :title="relationName(stat.relation)">{{
              relationName(stat.relation)
            }}</CommonTableCell>
            <CommonTableCell :class="NUMBER">{{ formatCount(stat.scans) }}</CommonTableCell>
            <CommonTableCell :class="NUMBER">{{ formatCount(stat.fullScans) }}</CommonTableCell>
            <CommonTableCell :class="NUMBER">{{ ms(stat.selfMs) }}</CommonTableCell>
            <CommonTableCell :class="NUMBER">{{ count(stat.rows) }}</CommonTableCell>
          </CommonTableRow>
        </CommonTableBody>
      </CommonTable>
    </template>
  </div>
</template>

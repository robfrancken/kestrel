<script setup lang="ts">
import type { EngineId } from '@suite/contracts';
import { computed } from 'vue';

// Engine marks: simple monograms in each engine's customary color, and a generic database for anything else
// (engine ids are open, spec 01 §10). Not the engines' trademarked logos.
const props = defineProps<{ engine: EngineId; size?: number }>();
const MARKS: Record<string, { label: string; color: string; text?: string }> = {
  postgres: { label: 'Pg', color: '#336791' },
  mysql: { label: 'My', color: '#00758f' },
  mariadb: { label: 'Ma', color: '#c0765a' },
  sqlite: { label: 'Lt', color: '#0f80cc' },
  libsql: { label: 'Ls', color: '#0f766e' },
  cockroachdb: { label: 'Cr', color: '#6933ff' },
  redshift: { label: 'Rs', color: '#8c4fff' },
  // DuckDB's and ClickHouse's yellows take dark text: white on them can't be read.
  duckdb: { label: 'Dk', color: '#fff000', text: '#1f1f1f' },
  sqlserver: { label: 'Ms', color: '#a91d22' },
  clickhouse: { label: 'Ch', color: '#faff69', text: '#1f1f1f' },
};
const mark = computed(() => MARKS[props.engine] ?? null);
</script>

<template>
  <svg
    :width="size ?? 16"
    :height="size ?? 16"
    viewBox="0 0 16 16"
    role="img"
    translate="no"
    :aria-label="engine"
    :data-testid="`shared.engineIcon.${mark ? engine : 'generic'}`"
  >
    <template v-if="mark">
      <rect width="16" height="16" rx="3.5" :fill="mark.color" />
      <text
        x="8"
        y="11.25"
        text-anchor="middle"
        font-size="8"
        font-weight="700"
        :fill="mark.text ?? '#fff'"
        font-family="system-ui, sans-serif"
      >
        {{ mark.label }}
      </text>
    </template>
    <g v-else fill="none" stroke="currentColor" stroke-width="1.3">
      <ellipse cx="8" cy="4" rx="5.5" ry="2.2" />
      <path d="M2.5 4v8c0 1.2 2.5 2.2 5.5 2.2s5.5-1 5.5-2.2V4M2.5 8c0 1.2 2.5 2.2 5.5 2.2s5.5-1 5.5-2.2" />
    </g>
  </svg>
</template>

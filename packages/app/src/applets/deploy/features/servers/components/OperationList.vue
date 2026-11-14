<script setup lang="ts">
import type { ServerOperation } from '@suite/contracts';
import { ChevronRight, FileCode, Package, Terminal } from '@lucide/vue';
import { shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { commandLine } from '../composables/view';
import UnifiedDiff from './UnifiedDiff.vue';

// A change set's operations, exactly as they run (deploy Phase 2 plan §3.1): each file with what happens to it, its
// owner, mode and drift, and its diff on demand; each command as the argv it runs, with why; and the packages with
// their sources. The text is the core's, shown as text. `prefix` names each row's test id.
const props = defineProps<{ operations: readonly ServerOperation[]; prefix: string }>();
const { t } = useI18n();
const expanded = shallowRef<ReadonlySet<number>>(new Set());

function toggle(n: number): void {
  const next = new Set(expanded.value);
  if (!next.delete(n)) next.add(n);
  expanded.value = next;
}

function change(op: Extract<ServerOperation, { kind: 'file' }>): string {
  if (op.before === null) return t('deploy.changes.file.created');
  if (op.after === null) return t('deploy.changes.file.removed');
  return t(op.diff === '' ? 'deploy.changes.file.unchanged' : 'deploy.changes.file.changed');
}

const ROW = 'grid grid-cols-[1rem_minmax(0,1fr)] items-start gap-2 rounded-md px-2 py-1.5 text-xs';
</script>

<template>
  <ol class="grid gap-0.5" :aria-label="t('deploy.changes.operations')">
    <li v-for="(op, n) in props.operations" :key="n" class="grid gap-1">
      <template v-if="op.kind === 'file'">
        <button
          type="button"
          class="hover:bg-surface-3 focus-visible:ring-ring text-left outline-none focus-visible:ring-2"
          :class="ROW"
          :aria-expanded="expanded.has(n)"
          :data-testid="`${prefix}.${n}`"
          @click="toggle(n)"
        >
          <ChevronRight
            class="text-text-3 mt-px size-3.5 transition-transform motion-reduce:transition-none"
            :class="expanded.has(n) ? 'rotate-90' : ''"
            aria-hidden="true"
          />
          <span class="grid min-w-0 gap-0.5">
            <span class="flex min-w-0 items-center gap-1.5">
              <FileCode class="text-text-3 size-3.5 shrink-0" aria-hidden="true" />
              <span class="text-text min-w-0 truncate font-mono" :title="op.path">{{ op.path }}</span>
              <span class="text-text-2 shrink-0">{{ change(op) }}</span>
            </span>
            <span class="text-text-3 flex flex-wrap gap-x-2 font-mono">
              <span>{{ `${op.owner}:${op.group} ${op.mode}` }}</span>
              <span
                v-if="op.drift !== null && op.drift !== 'none'"
                class="bg-warning-soft text-warning rounded px-1 font-sans font-medium"
                >{{ t(`deploy.changes.drift.${op.drift}`) }}</span
              >
            </span>
          </span>
        </button>
        <UnifiedDiff
          v-if="expanded.has(n)"
          class="ml-6"
          :diff="op.diff"
          :label="t('deploy.changes.diffOf', { path: op.path })"
        />
      </template>
      <div v-else-if="op.kind === 'command'" :class="ROW" :data-testid="`${prefix}.${n}`">
        <Terminal class="text-text-3 mt-px size-3.5" aria-hidden="true" />
        <span class="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <code class="text-text font-mono break-all">{{ commandLine(op) }}</code>
          <span class="text-text-3">{{ t(`deploy.changes.why.${op.why}`) }}</span>
        </span>
      </div>
      <div v-else :class="ROW" :data-testid="`${prefix}.${n}`">
        <Package class="text-text-3 mt-px size-3.5" aria-hidden="true" />
        <span class="grid min-w-0 gap-0.5">
          <span v-if="op.sources.length > 0" class="text-text-2">{{
            t('deploy.changes.packages.sources', { sources: op.sources.join(' ') })
          }}</span>
          <span v-if="op.install.length > 0" class="text-text">{{
            t('deploy.changes.packages.install', { packages: op.install.join(' ') })
          }}</span>
          <span v-if="op.remove.length > 0" class="text-text">{{
            t('deploy.changes.packages.remove', { packages: op.remove.join(' ') })
          }}</span>
        </span>
      </div>
    </li>
  </ol>
</template>

<script setup lang="ts">
import { TriangleAlert } from '@lucide/vue';
import type { StatementSummary } from '@suite/contracts';
import { tokenize, type Token } from '@suite/sql-tools';
import { CommonBadge } from '@suite/ui-kit';
import { computed } from 'vue';

import { kindKey, reasonKey } from '../composables/reasons';

// Each statement the gate stopped, with lightweight highlighting (editor tokens), its kind and its reasons.
const props = defineProps<{ statements: readonly StatementSummary[]; t: (key: string) => string }>();

const TOKEN_COLORS: Partial<Record<Token['type'], string>> = {
  keyword: 'var(--editor-keyword)',
  string: 'var(--editor-string)',
  number: 'var(--editor-number)',
  comment: 'var(--editor-comment)',
  operator: 'var(--editor-operator)',
};

const rows = computed(() => props.statements.map((s) => ({ ...s, tokens: tokenize(s.sql, 'generic') })));
</script>

<template>
  <ol class="grid max-h-72 gap-2 overflow-auto" data-testid="safety.confirm.statements">
    <li
      v-for="s in rows"
      :key="s.index"
      class="rounded border p-2"
      :class="s.classification.destructive ? 'border-destructive/60' : ''"
      data-testid="safety.confirm.statement"
    >
      <div class="mb-1 flex items-center gap-2">
        <CommonBadge variant="secondary" class="font-mono text-[10px]" data-testid="safety.confirm.kind">{{
          t(kindKey(s.classification.kind))
        }}</CommonBadge>
        <span
          v-if="s.classification.destructive"
          class="text-destructive flex items-center gap-1 text-xs font-medium"
          data-testid="safety.confirm.destructive"
        >
          <TriangleAlert class="size-3.5" aria-hidden="true" />{{ t('safety.confirm.destructive') }}
        </span>
      </div>
      <pre class="bg-muted overflow-x-auto rounded p-1.5 font-mono text-xs whitespace-pre-wrap"><span
          v-for="token in s.tokens"
          :key="token.start"
          :data-token="token.type"
          :style="TOKEN_COLORS[token.type] ? { color: TOKEN_COLORS[token.type] } : undefined"
        >{{ token.text }}</span></pre>
      <ul v-if="s.classification.reasons.length > 0" class="mt-1 grid gap-0.5 text-xs">
        <li v-for="reason in s.classification.reasons" :key="reason" data-testid="safety.confirm.reason">
          {{ t(reasonKey(reason)) }}
        </li>
      </ul>
    </li>
  </ol>
</template>

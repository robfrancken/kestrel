<script setup lang="ts">
import type { CodeValueNode } from '@suite/contracts';
import { Copy } from '@lucide/vue';
import { CommonButton, CommonChip } from '@suite/ui-kit';
import { shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { childrenOf, summarize } from '../composables/values';
import { valueTree } from '../markdown/build';
import ValueTree from './ValueTree.vue';

// The run's dump() calls (run-code design §3.2 "Captures"; UI design pass v2, board "ComResults"), one under another,
// each a soft grey card (the board's #fafafa: the card colour in light, a step up from it in dark) with its number and
// Copy (the value as indented text, as the run's export writes it). A number or a boolean shows big; an object,
// model, collection or array shows its class or kind in bold ink and its first fields as chips, "+N more", and Show
// all for the whole tree; anything else is the tree.
const props = defineProps<{ dumps: readonly CodeValueNode[] }>();
const { t } = useI18n();
const shell = useShell();

/** How many fields the chips show before "+N more". */
const CHIPS = 3;
const SCALARS = new Set<CodeValueNode['type']>(['int', 'float', 'bool', 'null']);
const COMPOSITE = new Set<CodeValueNode['type']>(['object', 'model', 'collection', 'array']);
const shownAll = shallowRef<ReadonlySet<number>>(new Set());

const fields = (node: CodeValueNode) =>
  (childrenOf(node) ?? []).map((child) => ({ key: String(child.key), text: summarize(child.node, t) }));
function showAll(index: number): void {
  shownAll.value = new Set([...shownAll.value, index]);
}
function copy(index: number): void {
  const node = props.dumps[index];
  if (node) void shell.platform.clipboard.writeText(valueTree(node, t)).catch(() => undefined);
}
</script>

<template>
  <p v-if="dumps.length === 0" class="text-text-3 p-3 text-xs" data-testid="code.dumps.empty">
    {{ t('code.dumps.empty') }}
  </p>
  <ol v-else class="grid gap-3 py-1">
    <li
      v-for="(dump, index) in dumps"
      :key="index"
      class="bg-surface-1 dark:bg-muted grid content-start gap-2.5 rounded-[12px] px-3.5 py-3"
      :data-testid="`code.dumps.${index}`"
    >
      <div class="flex items-center gap-2">
        <CommonChip mono>{{ t('code.dumps.item', { n: index + 1 }) }}</CommonChip>
        <span class="flex-1" />
        <CommonButton
          variant="ghost"
          size="icon-xs"
          class="text-text-3"
          :aria-label="t('code.dumps.copy', { n: index + 1 })"
          :title="t('code.dumps.copy', { n: index + 1 })"
          :data-testid="`code.dumps.${index}.copy`"
          @click="copy(index)"
        >
          <Copy class="size-3.5" aria-hidden="true" />
        </CommonButton>
      </div>
      <p
        v-if="SCALARS.has(dump.type)"
        class="text-text font-mono text-[calc(var(--suite-ui-font-size)*28/14)] leading-tight font-semibold tabular-nums"
        :data-testid="`code.dumps.${index}.value`"
      >
        {{ summarize(dump, t) }}
      </p>
      <template v-else-if="COMPOSITE.has(dump.type) && !shownAll.has(index)">
        <p class="text-text font-mono text-sm font-semibold break-all">{{ summarize(dump, t) }}</p>
        <div class="flex flex-wrap items-center gap-1.5">
          <CommonChip v-for="field in fields(dump).slice(0, CHIPS)" :key="field.key" mono class="max-w-full"
            ><span class="truncate">{{
              t('code.dumps.field', { key: field.key, value: field.text })
            }}</span></CommonChip
          >
          <CommonChip v-if="fields(dump).length > CHIPS" mono>{{
            t('code.dumps.more', { n: fields(dump).length - CHIPS })
          }}</CommonChip>
        </div>
        <CommonButton
          v-if="fields(dump).length > 0"
          variant="ghost"
          size="xs"
          class="text-text-2 justify-self-start px-1"
          :data-testid="`code.dumps.${index}.showAll`"
          @click="showAll(index)"
          >{{ t('code.dumps.showAll') }}</CommonButton
        >
      </template>
      <ValueTree v-else :node="dump" :path="`dump${index}`" />
    </li>
  </ol>
</template>

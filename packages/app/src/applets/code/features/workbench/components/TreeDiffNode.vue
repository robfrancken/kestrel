<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { summarize } from '../composables/values';
import type { TreeDiff } from '../diff';

// One node of a value's diff (query-lens design §6.2): an unchanged subtree as one quiet line, a changed value as
// old → new, an added or removed one marked, and a changed container with its entries under it. Values are text.
const props = defineProps<{ diff: TreeDiff; label: string; testId: string }>();
const { t } = useI18n();
const text = (node: Parameters<typeof summarize>[0]): string => summarize(node, t);
const prefix = computed(() => (props.label === '' ? '' : `${props.label}: `));
</script>

<template>
  <li class="grid" :data-testid="testId" :data-kind="diff.kind">
    <span v-if="diff.kind === 'same'" class="text-text-3 truncate">{{ prefix }}{{ text(diff.node) }}</span>
    <span v-else-if="diff.kind === 'changed'" class="break-all">
      {{ prefix }}<span class="bg-danger-soft text-danger rounded-sm px-0.5">{{ text(diff.before) }}</span>
      <span aria-hidden="true" class="px-1">{{ t('code.diff.arrow') }}</span
      ><span class="sr-only">{{ t('code.diff.becomes') }}</span>
      <span class="bg-success-soft text-success rounded-sm px-0.5">{{ text(diff.after) }}</span>
    </span>
    <span v-else-if="diff.kind === 'added'" class="bg-success-soft text-success rounded-sm px-0.5 break-all"
      ><span aria-hidden="true">{{ t('code.diff.sign.add') }} </span
      ><span class="sr-only">{{ t('code.diff.line.add') }} </span>{{ prefix }}{{ text(diff.after) }}</span
    >
    <span v-else-if="diff.kind === 'removed'" class="bg-danger-soft text-danger rounded-sm px-0.5 break-all"
      ><span aria-hidden="true">{{ t('code.diff.sign.del') }} </span
      ><span class="sr-only">{{ t('code.diff.line.del') }} </span>{{ prefix }}{{ text(diff.before) }}</span
    >
    <template v-else>
      <span class="text-text truncate">{{ prefix }}{{ text(diff.after) }}</span>
      <ul class="border-line-faint ml-1 grid border-l pl-3">
        <TreeDiffNode
          v-for="(entry, index) in diff.entries"
          :key="`${entry.group ?? ''}:${entry.key}`"
          :diff="entry.diff"
          :label="
            entry.group === 'relation' ? `${entry.key} (${t('code.value.note.relation')})` : String(entry.key)
          "
          :test-id="`${testId}.${index}`"
        />
      </ul>
    </template>
  </li>
</template>

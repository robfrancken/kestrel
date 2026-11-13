<script setup lang="ts">
import { CommonBadge } from '@suite/ui-kit';
import { Lock } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import type { EditHint } from './use-result-editing';

// Why a result can't be edited (WP 3.1 scope item 1): a small note in the result's header bar, as a grey badge with a
// lock (UI-27, board NebQuery's "Read only"). A reason whose full
// sentence is long (WP 5.5's asyncMutations) shows a short one, with the full sentence as its tooltip.
const props = defineProps<{ reason: EditHint; resultId: string; engine?: string }>();
const i18n = useI18n();
const t = i18n.t;
const params = computed(() => ({ engine: props.engine ?? '' }));
const full = computed(() => t(`query.edits.hint.${props.reason}`, params.value));
const short = computed(() =>
  i18n.te(`query.edits.hintShort.${props.reason}`)
    ? t(`query.edits.hintShort.${props.reason}`, params.value)
    : full.value,
);
</script>

<template>
  <CommonBadge
    tone="neutral"
    :dot="false"
    :title="full"
    :data-testid="`query.result.${resultId}.notEditable`"
  >
    <Lock class="size-3" aria-hidden="true" />
    {{ short }}
  </CommonBadge>
</template>

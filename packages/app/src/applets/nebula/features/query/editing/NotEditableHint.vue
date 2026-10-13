<script setup lang="ts">
import { Lock } from '@lucide/vue';
import { useI18n } from 'vue-i18n';

import type { EditHint } from './use-result-editing';

// Why a result can't be edited (WP 3.1 scope item 1): a small note in the result's header bar.
defineProps<{ reason: EditHint; resultId: string }>();
const { t } = useI18n();
</script>

<template>
  <span
    class="text-muted-foreground flex items-center gap-1"
    :title="t(`query.edits.hint.${reason}`)"
    :data-testid="`query.result.${resultId}.notEditable`"
  >
    <Lock class="size-3" />
    {{ t(`query.edits.hint.${reason}`) }}
  </span>
</template>

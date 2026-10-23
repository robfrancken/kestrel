<script setup lang="ts">
import type { SubmitRecord, WithdrawPreview } from '@suite/contracts';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

// A check run or commit status as the previews show it (review design §3.5, Phase 2 plan §3.2): what it is, then its
// text, as plain text, since its summary quotes repository text.
const props = defineProps<{ record: SubmitRecord | WithdrawPreview['record'] }>();
const { t } = useI18n();

const text = computed(() => {
  const { record } = props;
  if (record.kind === 'checkRun')
    return `${t('review.finish.record.checkRun', { name: record.name, conclusion: record.conclusion })}\n${record.title}\n\n${record.summary}`;
  if (record.kind === 'status')
    return t('review.finish.record.status', {
      context: record.context,
      state: record.state,
      description: record.description,
    });
  return t('review.finish.record.none');
});
</script>

<template>
  <pre>{{ text }}</pre>
</template>

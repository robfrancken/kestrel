<script setup lang="ts">
import type { ReviewEvidence } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { useEvidenceImages } from '../composables/images';
import { sha7 } from '../composables/model';

// A step's screenshots (review Phase 2 plan §3.4, "UI"): a thumbnail per screenshot, from the core's bytes, that opens
// the viewer, labelled with its commit when it was taken on an earlier one.
const props = defineProps<{
  stepId: string;
  title: string;
  evidence: readonly ReviewEvidence[];
  testedSha: string;
}>();
const emit = defineEmits<{ open: [evidence: ReviewEvidence] }>();
const { t } = useI18n();
const { urls } = useEvidenceImages();

function label(evidence: ReviewEvidence, index: number): string {
  const shot = t('review.evidence.thumbnail', {
    n: index + 1,
    total: props.evidence.length,
    title: props.title,
  });
  return evidence.sha === props.testedSha
    ? shot
    : `${shot} · ${t('review.evidence.fromCommit', { sha: sha7(evidence.sha) })}`;
}
</script>

<template>
  <ul
    v-if="evidence.length > 0"
    class="flex flex-wrap items-center gap-1.5 pl-[34px]"
    :aria-label="t('review.evidence.listLabel', { title })"
  >
    <li v-for="(item, index) in evidence" :key="item.id">
      <CommonButton
        variant="outline"
        class="relative h-12 w-16 overflow-hidden p-0"
        :aria-label="label(item, index)"
        :title="label(item, index)"
        :data-testid="`review.step.${stepId}.evidence.${item.id}`"
        @click="emit('open', item)"
      >
        <img v-if="urls.get(item.id)" :src="urls.get(item.id)" alt="" class="size-full object-cover" />
        <span
          v-if="item.sha !== testedSha"
          class="bg-surface-1/90 text-text-2 absolute inset-x-0 bottom-0 truncate px-0.5 font-mono text-[10px]"
          >{{ sha7(item.sha) }}</span
        >
      </CommonButton>
    </li>
  </ul>
</template>

<script setup lang="ts">
import type { ReviewSession } from '@suite/contracts';
import { ExternalLink } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { targetAction } from '../composables/model';
import { useImageSiteStore } from '../stores/image-site';
import { useReviewStore } from '../stores/review';

// The session's image target (review Phase 3 plan §3.5; 2.74.0): the image by its digest, and its site once sites ran
// it: Open site while it serves, else a line saying sites hasn't run it yet. Change… lets the tester pick another way.

const props = defineProps<{
  session: ReviewSession;
  target: { reference: string; digest: string; siteId: string | null };
  readOnly: boolean;
}>();
const emit = defineEmits<{ change: [] }>();
const { t } = useI18n();
const store = useReviewStore();
const images = useImageSiteStore();

const name = computed(() => `${props.target.reference}@${props.target.digest.slice(0, 19)}…`);
const builtBy = computed(() => (images.image?.digest === props.target.digest ? images.image.builtBy : null));
const url = computed(() => images.site?.url ?? null);

function openOrCopy(): void {
  const shown = url.value;
  if (shown === null) return;
  if (targetAction(shown) === 'open') void store.openLink(shown);
  else void store.copy(shown);
}
</script>

<template>
  <div class="grid w-full gap-1.5" data-testid="review.target.image">
    <p class="text-text text-sm">
      {{ t('review.image.target') }}
      <code class="font-mono text-xs break-all" data-testid="review.target.image.name">{{ name }}</code>
    </p>
    <p v-if="builtBy" class="text-text-3 text-xs" data-testid="review.target.image.builtBy">
      {{ t('review.image.builtBy', { login: builtBy, sha: session.testedSha.slice(0, 7) }) }}
    </p>
    <div class="flex flex-wrap items-center gap-2">
      <CommonButton
        v-if="url"
        size="sm"
        variant="outline"
        data-testid="review.target.image.open"
        @click="openOrCopy"
      >
        <ExternalLink class="size-3.5" aria-hidden="true" />{{ t('review.target.openSite') }}
      </CommonButton>
      <span v-else class="text-text-2 text-xs" data-testid="review.target.image.notRunning">{{
        t('review.image.notRunning')
      }}</span>
      <CommonButton
        v-if="!readOnly && !url && images.canRun()"
        size="sm"
        variant="ghost"
        data-testid="review.target.image.run"
        @click="images.runImage()"
        >{{ t('review.image.runAgain') }}</CommonButton
      >
      <CommonButton
        v-if="!readOnly"
        size="sm"
        variant="ghost"
        data-testid="review.target.image.change"
        @click="emit('change')"
        >{{ t('review.target.change') }}</CommonButton
      >
    </div>
  </div>
</template>

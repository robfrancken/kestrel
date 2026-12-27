<script setup lang="ts">
import type { PullPreflight } from '@suite/contracts';
import { ClipboardCopy, ExternalLink } from '@lucide/vue';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
} from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { useReviewStore } from '../stores/review';

// The recommended branch rules (review Phase 2 plan §3.5), for an admin: the ruleset as JSON text to import on GitHub,
// with Copy and Open rules on GitHub. {brand} never writes branch rules.
const props = defineProps<{ preflight: PullPreflight }>();
const open = defineModel<boolean>('open', { required: true });
const { t } = useI18n();
const store = useReviewStore();

function copy(): void {
  const ruleset = props.preflight.recommendedRuleset;
  if (ruleset !== null) void store.copy(ruleset, 'review.rules.copied', 'review.error.copyRules');
}
</script>

<template>
  <CommonDialog v-model:open="open">
    <CommonDialogContent
      :show-close-button="false"
      class="flex max-h-[90vh] flex-col sm:max-w-2xl"
      data-testid="review.rules.dialog"
    >
      <CommonDialogHeader>
        <CommonDialogTitle>{{
          t('review.rules.title', { branch: preflight.branch.name })
        }}</CommonDialogTitle>
        <CommonDialogDescription>{{
          t('review.rules.description', { check: preflight.check })
        }}</CommonDialogDescription>
      </CommonDialogHeader>
      <pre
        class="bg-surface-2 text-text min-h-0 flex-1 overflow-auto rounded-[var(--suite-radius-card)] p-3 font-mono text-xs"
        tabindex="0"
        role="region"
        :aria-label="t('review.rules.textLabel')"
        data-testid="review.rules.text"
        >{{ preflight.recommendedRuleset }}</pre>
      <!-- Close first, as every dialog's dismissal; Copy, what the dialog is for, last (the dialogs sweep). -->
      <CommonDialogFooter class="gap-2">
        <CommonButton variant="secondary" data-testid="review.rules.close" @click="open = false">{{
          t('review.rules.close')
        }}</CommonButton>
        <CommonButton
          v-if="preflight.branch.rulesUrl"
          variant="outline"
          data-testid="review.rules.open"
          @click="store.openLink(preflight.branch.rulesUrl)"
        >
          <ExternalLink class="size-3.5" aria-hidden="true" />
          {{ t('review.rules.open') }}
        </CommonButton>
        <CommonButton data-testid="review.rules.copy" @click="copy">
          <ClipboardCopy class="size-3.5" aria-hidden="true" />
          {{ t('review.rules.copy') }}
        </CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>

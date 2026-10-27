<script setup lang="ts">
import type { ReviewFinding } from '@suite/contracts';
import { ExternalLink } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { requestText } from '../composables/findings';
import { OPEN_REQUEST, useFindingsStore } from '../stores/findings';
import { useReviewStore } from '../stores/review';

// A finding's records of its step's requests (capture and snapshot design §8.3; WP 14.14b): each request's line, then
// its queries, exceptions, log lines, mail and jobs as text, from the finding's own copy. Open in sites shows the
// request in sites' inspector only while capture still holds it; once capture no longer does, the copy here is what
// there is, and the row says so. Nothing here is a link or HTML.
const props = defineProps<{ finding: ReviewFinding }>();
const { t } = useI18n();
const findings = useFindingsStore();
const review = useReviewStore();
const canOpen = (): boolean => review.hasCommand(OPEN_REQUEST);
</script>

<template>
  <section class="grid gap-2" data-testid="review.finding.records">
    <h4 class="text-text-2 text-xs font-medium">
      {{ t('review.finding.records') }}
    </h4>
    <p
      v-if="finding.requests.length === 0"
      class="text-text-3 text-xs"
      data-testid="review.finding.records.none"
    >
      {{
        t(finding.siteId === null ? 'review.finding.recordsState.noSite' : 'review.finding.recordsState.none')
      }}
    </p>
    <ul v-else class="grid gap-2">
      <li
        v-for="request in props.finding.requests"
        :key="request.requestId"
        class="border-line grid gap-1 rounded-[var(--suite-radius-card)] border px-2 py-1.5"
        :data-testid="`review.finding.request.${request.requestId}`"
      >
        <div class="flex min-w-0 items-center gap-2">
          <p
            class="min-w-0 flex-1 truncate font-mono text-xs"
            :class="(request.status ?? 0) >= 500 ? 'text-danger' : 'text-text'"
          >
            {{ request.method }} {{ request.path }} {{ request.status ?? '' }}
          </p>
          <CommonButton
            v-if="canOpen() && !findings.gone.has(request.requestId)"
            size="xs"
            variant="ghost"
            :data-testid="`review.finding.request.${request.requestId}.open`"
            @click="findings.openRequest(request.requestId)"
          >
            <ExternalLink class="size-3" aria-hidden="true" />
            {{ t('review.finding.request.open') }}
          </CommonButton>
        </div>
        <p
          v-if="findings.gone.has(request.requestId)"
          class="text-text-3 text-xs"
          role="status"
          :data-testid="`review.finding.request.${request.requestId}.copy`"
        >
          {{ t('review.finding.request.copy') }}
        </p>
        <pre
          class="bg-surface-2 text-text-2 max-h-48 overflow-auto rounded-md px-2 py-1.5 font-mono text-xs whitespace-pre-wrap"
          tabindex="0"
          :aria-label="t('review.finding.request.label', { method: request.method, path: request.path })"
          v-text="requestText(request, t)"
        />
      </li>
    </ul>
    <p
      v-if="finding.requestsOmitted > 0"
      class="text-text-3 text-xs"
      data-testid="review.finding.records.omitted"
    >
      {{ t('review.finding.recordsState.omitted', { n: finding.requestsOmitted }, finding.requestsOmitted) }}
    </p>
    <p v-if="finding.requestsInvalid > 0" class="text-text-3 text-xs">
      {{ t('review.finding.recordsState.invalid', { n: finding.requestsInvalid }, finding.requestsInvalid) }}
    </p>
  </section>
</template>

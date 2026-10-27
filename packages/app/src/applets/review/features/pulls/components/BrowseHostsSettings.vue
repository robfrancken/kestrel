<script setup lang="ts">
import type { BrowserHost } from '@suite/contracts';
import { Trash2 } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { hostKey } from '../composables/window';
import { useReviewStore } from '../stores/review';

// Settings → review's remembered hosts (review Phase 3 plan §3.1.4, PR 10): what every review window of the chosen
// repository may reach beyond its target, from Always allow in the strip, each with Remove (review.browser.forget).
const { t } = useI18n();
const review = useReviewStore();

const repository = computed(() => review.repository);
const hosts = shallowRef<BrowserHost[]>([]);
const failed = shallowRef(false);

async function load(): Promise<void> {
  const shown = repository.value;
  failed.value = false;
  if (!shown) {
    hosts.value = [];
    return;
  }
  try {
    hosts.value = await review.context().core.review.browser.hosts({ repository: shown });
  } catch {
    failed.value = true;
  }
}

async function remove(host: BrowserHost): Promise<void> {
  const shown = repository.value;
  if (!shown) return;
  try {
    await review.context().core.review.browser.forget({ repository: shown, ...host });
    await load();
  } catch (error) {
    review.fail('review.settings.hosts.error', error);
  }
}

watch(repository, () => void load(), { immediate: true });
</script>

<template>
  <div class="grid gap-2" data-testid="review.settings.hosts">
    <p class="text-text-2 text-xs">
      {{
        repository
          ? t('review.settings.hosts.intro', { repository: `${repository.owner}/${repository.name}` })
          : t('review.settings.hosts.noRepository')
      }}
    </p>
    <p v-if="failed" class="text-danger text-xs" role="alert">{{ t('review.settings.hosts.loadFailed') }}</p>
    <p v-else-if="repository && hosts.length === 0" class="text-text-3 text-xs">
      {{ t('review.settings.hosts.none') }}
    </p>
    <ul v-else class="grid gap-1">
      <li v-for="host in hosts" :key="hostKey(host)" class="flex items-center gap-2 text-sm">
        <span class="text-text min-w-0 flex-1 truncate font-mono text-xs">{{ hostKey(host) }}</span>
        <CommonButton
          variant="ghost"
          size="xs"
          :aria-label="t('review.settings.hosts.removeLabel', { host: hostKey(host) })"
          :data-testid="`review.settings.hosts.${hostKey(host)}.remove`"
          @click="remove(host)"
        >
          <Trash2 class="size-3.5" aria-hidden="true" />
          {{ t('review.settings.hosts.remove') }}
        </CommonButton>
      </li>
    </ul>
  </div>
</template>

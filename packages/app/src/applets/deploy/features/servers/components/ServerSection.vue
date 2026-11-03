<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import { useChangesOff } from '../composables/changes-off';
import { accessHint, canChange, type SectionRow } from '../composables/view';
import { useChangesStore } from '../stores/changes';
import { useServerPageStore } from '../stores/page';

// One section of the Server page (plan §3.3, §3.4): its own content in the slot, then one row per item with the
// changes it offers, each ending in Review changes. Every section changes the Server through change sets, which need
// root or passwordless sudo, so without either it says what to add instead, and that {brand} never asks for a sudo
// password; or, for a deploy user's record, which record of the same machine to use (deploy Phase 3 plan §3.6).
withDefaults(defineProps<{ section: string; rows?: readonly SectionRow[]; empty?: string }>(), {
  rows: () => [],
  empty: '',
});
const { t } = useI18n();
const page = useServerPageStore();
const changes = useChangesStore();
const changesOff = useChangesOff();
const locked = computed(() => page.probe !== null && !canChange(page.probe.privilege));
</script>

<template>
  <section class="flex min-h-0 flex-1 flex-col" :data-testid="`deploy.server.${section}`">
    <EmptyState
      v-if="locked"
      :title="t('deploy.server.sudoRequired', { server: page.server?.name ?? '' })"
      :description="accessHint(t, page.server?.user ?? '', page.peers[0] ?? null)"
      :data-testid="`deploy.server.${section}.sudoRequired`"
    />
    <div v-else class="grid content-start gap-3 p-4">
      <slot />
      <p
        v-if="rows.length === 0 && empty !== ''"
        class="text-text-2 text-sm"
        :data-testid="`deploy.server.${section}.empty`"
      >
        {{ empty }}
      </p>
      <ul v-else-if="rows.length > 0" class="grid gap-1.5">
        <li
          v-for="row in rows"
          :key="row.key"
          class="border-line flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-[var(--suite-radius-card)] border px-3 py-2 text-sm"
        >
          <span class="grid min-w-0 flex-1 gap-0.5">
            <span class="text-text font-medium break-words">{{ row.title }}</span>
            <template v-for="(detail, n) in row.details" :key="n">
              <code v-if="detail.code" class="text-text-2 font-mono text-xs break-all">{{
                detail.text
              }}</code>
              <span v-else class="text-text-2 text-xs">{{ detail.text }}</span>
            </template>
          </span>
          <span v-if="row.actions?.length" class="flex shrink-0 flex-wrap gap-1.5">
            <CommonButton
              v-for="action in row.actions"
              :key="action.testid"
              size="sm"
              variant="outline"
              :disabled-reason="changesOff"
              :data-testid="action.testid"
              @click="changes.reviewHere(action.request)"
              >{{ action.label }}</CommonButton
            >
          </span>
        </li>
      </ul>
    </div>
  </section>
</template>

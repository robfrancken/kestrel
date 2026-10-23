<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import { canChange, type SectionRow } from '../composables/view';
import { useServerPageStore } from '../stores/page';

// One section of the Server page (plan §3.3, §3.4): what the Server holds for it, read-only, one row per item. Every
// section changes the Server through change sets, which need root or passwordless sudo, so without either it says
// what to add instead, and that {brand} never asks for a sudo password.
defineProps<{ section: string; rows: readonly SectionRow[]; empty: string }>();
const { t } = useI18n();
const page = useServerPageStore();
const locked = computed(() => page.probe !== null && !canChange(page.probe.privilege));
</script>

<template>
  <section class="flex min-h-0 flex-1 flex-col" :data-testid="`deploy.server.${section}`">
    <EmptyState
      v-if="locked"
      :title="t('deploy.server.sudoRequired', { server: page.server?.name ?? '' })"
      :description="t('deploy.server.sudoHint', { user: page.server?.user ?? '' })"
      :data-testid="`deploy.server.${section}.sudoRequired`"
    />
    <div v-else class="grid content-start gap-3 p-4">
      <slot />
      <p v-if="rows.length === 0" class="text-text-2 text-sm" :data-testid="`deploy.server.${section}.empty`">
        {{ empty }}
      </p>
      <ul v-else class="grid gap-1.5">
        <li
          v-for="row in rows"
          :key="row.key"
          class="border-line grid gap-0.5 rounded-[var(--suite-radius-card)] border px-3 py-2 text-sm"
        >
          <span class="text-text font-medium break-words">{{ row.title }}</span>
          <template v-for="(detail, n) in row.details" :key="n">
            <code v-if="detail.code" class="text-text-2 font-mono text-xs break-all">{{ detail.text }}</code>
            <span v-else class="text-text-2 text-xs">{{ detail.text }}</span>
          </template>
        </li>
      </ul>
    </div>
  </section>
</template>

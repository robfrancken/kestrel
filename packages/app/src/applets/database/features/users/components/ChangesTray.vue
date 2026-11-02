<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import type { StagedChange } from '../composables/changes';
import { describeChange } from '../composables/format';

// The staged changes (WP 5.11 plan §2.9): one line per change, each removable, and Discard all. Nothing runs until
// Review changes; a password shows only as "a new password".

defineProps<{ changes: StagedChange[] }>();
const emit = defineEmits<{ remove: [id: string]; discard: [] }>();
const { t } = useI18n();
</script>

<template>
  <section
    class="border-line bg-surface-1 grid max-h-48 gap-1 overflow-auto border-t px-3 py-2"
    :aria-label="t('users.changes.label')"
    data-testid="users.changes.tray"
  >
    <div class="flex items-center gap-2">
      <h3 class="text-text-2 text-xs font-medium">
        {{ t('users.changes.title', { count: changes.length }) }}
      </h3>
      <CommonButton
        class="ml-auto"
        size="sm"
        variant="ghost"
        data-testid="users.changes.discard"
        @click="emit('discard')"
        >{{ t('users.changes.discard', { count: changes.length }, changes.length) }}</CommonButton
      >
    </div>
    <ul class="grid gap-0.5">
      <li
        v-for="change in changes"
        :key="change.id"
        class="flex items-center gap-2 text-sm"
        data-testid="users.changes.row"
      >
        <span class="min-w-0 flex-1 truncate" dir="ltr" style="unicode-bidi: isolate">{{
          describeChange(change, t)
        }}</span>
        <CommonButton
          size="sm"
          variant="ghost"
          :aria-label="t('users.changes.removeLabel', { change: describeChange(change, t) })"
          data-testid="users.changes.remove"
          @click="emit('remove', change.id)"
          >{{ t('users.changes.remove') }}</CommonButton
        >
      </li>
    </ul>
  </section>
</template>

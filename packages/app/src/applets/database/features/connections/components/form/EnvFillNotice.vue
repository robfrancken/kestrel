<script setup lang="ts">
import type { EnvConnectionField, EnvConnectionNote } from '@suite/contracts';
import { CommonButton, CommonNotice } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

// B7: the form was filled from a site's `.env`. Says so, and that nothing is saved until Save; names each field left
// blank and why; and once the core says `.env` changed since, offers to fill the form again.
defineProps<{
  siteName: string;
  notes: { field: EnvConnectionField; note: EnvConnectionNote }[];
  changed: boolean;
}>();
defineEmits<{ refill: [] }>();
const { t } = useI18n();
</script>

<template>
  <CommonNotice data-testid="connections.form.fromEnv">
    <div class="grid gap-1.5">
      <p class="m-0">{{ t('connections.env.filled', { site: siteName }) }}</p>
      <ul v-if="notes.length > 0" class="m-0 list-none p-0" data-testid="connections.form.fromEnv.notes">
        <li
          v-for="item in notes"
          :key="item.field"
          :data-testid="`connections.form.fromEnv.note.${item.field}`"
        >
          {{ t(`connections.env.note.${item.note}`, { field: t(`connections.env.field.${item.field}`) }) }}
        </li>
      </ul>
      <div v-if="changed" class="flex flex-wrap items-center gap-2">
        <p class="m-0" data-testid="connections.form.fromEnv.changed">{{ t('connections.env.changed') }}</p>
        <CommonButton
          type="button"
          variant="outline"
          size="sm"
          data-testid="connections.form.fromEnv.refill"
          @click="$emit('refill')"
          >{{ t('connections.env.refill') }}</CommonButton
        >
      </div>
    </div>
  </CommonNotice>
</template>

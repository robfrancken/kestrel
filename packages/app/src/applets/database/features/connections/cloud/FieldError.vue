<script setup lang="ts">
import { useI18n } from 'vue-i18n';

// A cloud field's error under it, from the form's validation or the core's refusal (`cloudField`), with the same test
// id as the driver fields' errors: `connections.form.error.<draft path>`.
defineProps<{ errors: Record<string, string>; field: string }>();
const { t } = useI18n();
</script>

<template>
  <p v-if="errors[field]" class="text-destructive text-xs" :data-testid="`connections.form.error.${field}`">
    {{ t(errors[field] ?? '') }}
  </p>
</template>

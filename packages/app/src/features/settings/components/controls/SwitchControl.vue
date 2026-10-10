<script setup lang="ts">
import { CommonSwitch } from '@suite/ui-kit';

// boolean → switch (WP 2.7 item 2).
defineProps<{ id: string; testid: string; modelValue: boolean }>();
const emit = defineEmits<{ update: [value: boolean] }>();
</script>

<template>
  <CommonSwitch
    :id="id"
    :model-value="modelValue"
    :data-testid="testid"
    @update:model-value="(value: boolean) => emit('update', value)"
  />
</template>

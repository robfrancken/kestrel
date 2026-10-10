<script setup lang="ts">
import type { SettingKey } from '@suite/contracts';
import { computed } from 'vue';

import { useSettingText } from '../../composables/search';

// One setting: its label, description and control (WP 2.7 item 2).
const props = defineProps<{ settingKey: SettingKey }>();
const text = useSettingText();
const label = computed(() => text.label(props.settingKey));
const description = computed(() => text.description(props.settingKey));
</script>

<template>
  <div
    class="flex flex-col gap-1"
    :data-testid="`settings.setting.${settingKey}`"
    :data-setting-key="settingKey"
  >
    <span class="font-medium">{{ label }}</span>
    <p v-if="description" class="text-muted-foreground text-xs">{{ description }}</p>
  </div>
</template>

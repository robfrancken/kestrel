<script setup lang="ts">
import {
  CommonButton,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuRadioGroup,
  CommonDropdownMenuRadioItem,
  CommonDropdownMenuTrigger,
} from '@suite/ui-kit';
import { ChevronDown } from '@lucide/vue';

import { KEYS_ONLY } from './display';

// The picker's footer (database 1.x §3.1): the referenced table and its display column, and Shown by ▾ to pick
// another column or keys only. In a grid cell the trigger stays out of the Tab order (Tab picks and moves there).
defineProps<{
  text: string;
  shown: string | null;
  choices: readonly string[];
  shownByLabel: string;
  keysOnlyLabel: string;
  focusable: boolean;
}>();
const open = defineModel<boolean>('open', { required: true });
const emit = defineEmits<{ choose: [column: string | null]; closed: [event: Event] }>();
</script>

<template>
  <div
    class="text-muted-foreground flex items-center gap-2 border-t px-2 py-1 text-xs"
    data-testid="foreignKeys.picker.footer"
  >
    <span class="min-w-0 flex-1 truncate">{{ text }}</span>
    <CommonDropdownMenu v-if="choices.length > 0" v-model:open="open">
      <CommonDropdownMenuTrigger as-child>
        <CommonButton
          variant="ghost"
          size="xs"
          :tabindex="focusable ? 0 : -1"
          data-testid="foreignKeys.picker.shownBy"
        >
          {{ shownByLabel }}
          <ChevronDown aria-hidden="true" />
        </CommonButton>
      </CommonDropdownMenuTrigger>
      <CommonDropdownMenuContent
        align="end"
        data-fk-picker-menu
        data-testid="foreignKeys.picker.shownBy.menu"
        @close-auto-focus="(event: Event) => emit('closed', event)"
      >
        <CommonDropdownMenuRadioGroup
          :model-value="shown ?? KEYS_ONLY"
          @update:model-value="(value) => emit('choose', value === KEYS_ONLY ? null : String(value))"
        >
          <CommonDropdownMenuRadioItem
            v-for="column in choices"
            :key="column"
            :value="column"
            :data-testid="`foreignKeys.picker.shownBy.${column}`"
            >{{ column }}</CommonDropdownMenuRadioItem
          >
          <CommonDropdownMenuRadioItem :value="KEYS_ONLY" data-testid="foreignKeys.picker.shownBy.keysOnly">{{
            keysOnlyLabel
          }}</CommonDropdownMenuRadioItem>
        </CommonDropdownMenuRadioGroup>
      </CommonDropdownMenuContent>
    </CommonDropdownMenu>
  </div>
</template>

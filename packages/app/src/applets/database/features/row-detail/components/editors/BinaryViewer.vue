<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { Download } from '@lucide/vue';
import { computed } from 'vue';

// Binary values (WP 2.2 item 9): the size and a hex preview of the first bytes, and "Save to file…" (or a hint in its
// place, when the value can't be saved from here).
const props = defineProps<{
  size: number;
  hex: string;
  /** Why Save to file… is disabled, or null when it isn't. */
  saveBlocked: string | null;
  hint?: string | undefined;
  testId: string;
  sizeLabel: string;
  saveLabel: string;
}>();
const emit = defineEmits<{ save: [] }>();
const grouped = computed(() => (props.hex.match(/.{1,2}/g) ?? []).join(' '));
</script>

<template>
  <div class="flex flex-col gap-1">
    <span class="text-muted-foreground text-xs tabular-nums" :data-testid="`${testId}.size`">{{
      sizeLabel
    }}</span>
    <code class="bg-muted rounded px-1.5 py-1 font-mono text-xs break-all" :data-testid="`${testId}.hex`">
      {{ grouped }}
    </code>
    <p v-if="hint" class="text-muted-foreground text-xs" :data-testid="`${testId}.hint`">{{ hint }}</p>
    <template v-else>
      <CommonButton
        size="xs"
        variant="outline"
        class="self-start"
        :disabled="saveBlocked !== null"
        :data-testid="`${testId}.save`"
        @click="emit('save')"
      >
        <Download class="size-3" />
        {{ saveLabel }}
      </CommonButton>
      <p v-if="saveBlocked" class="text-muted-foreground text-xs" :data-testid="`${testId}.save.reason`">
        {{ saveBlocked }}
      </p>
    </template>
  </div>
</template>

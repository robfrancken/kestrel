<script setup lang="ts">
import { ChevronDown } from '@lucide/vue';
import {
  CommonButton,
  CommonCollapsible,
  CommonCollapsibleContent,
  CommonCollapsibleTrigger,
} from '@suite/ui-kit';

// One "Show the …" fold of a push-to-deploy plan: a script, a key line or the workflow, exactly as it will be, shown on
// the press. `testid` names the text and `showTestid` its button.
defineProps<{ label: string; text: string; testid: string; showTestid: string }>();
</script>

<template>
  <CommonCollapsible>
    <CommonCollapsibleTrigger as-child>
      <CommonButton size="xs" variant="ghost" class="justify-self-start" :data-testid="showTestid">
        {{ label }}
        <ChevronDown class="size-3" aria-hidden="true" />
      </CommonButton>
    </CommonCollapsibleTrigger>
    <CommonCollapsibleContent>
      <pre
        class="bg-surface-2 text-text max-h-64 overflow-auto rounded-md px-3 py-2 font-mono text-xs break-all whitespace-pre-wrap"
        :data-testid="testid"
        >{{ text }}</pre>
    </CommonCollapsibleContent>
  </CommonCollapsible>
</template>

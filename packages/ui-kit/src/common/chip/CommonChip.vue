<script setup lang="ts">
// Written by hand (UI design pass §1b): a fact as a small grey tag, such as a host, a branch, a SHA, an engine version
// or "read-only". `mono` sets it in the mono face, for paths, hosts and SHAs. An icon before the words is sized for it.
import { TEXT_SMALL } from '#ui-kit/lib/variants';

const { mono = false } = defineProps<{ mono?: boolean }>();
</script>

<template>
  <span
    data-slot="chip"
    class="bg-neutral-soft text-text-2 inline-flex h-[20px] max-w-full shrink-0 items-center gap-1 rounded-[6px] px-[7px] whitespace-nowrap [&>svg]:size-3 [&>svg]:shrink-0"
    :class="[TEXT_SMALL, mono && 'font-mono']"
    ><slot
  /></span>
</template>

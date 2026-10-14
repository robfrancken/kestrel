<script setup lang="ts">
import { CommonButton, CommonKbd, CommonKbdGroup } from '#ui-kit/common';
</script>

<template>
  <div class="flex items-center gap-3">
    <CommonKbdGroup><CommonKbd>⇧</CommonKbd><CommonKbd>⌘</CommonKbd><CommonKbd>P</CommonKbd></CommonKbdGroup>
    <!-- An empty state's primary action with its shortcut (design language §3 items 7 and 8). -->
    <CommonButton>New connection <CommonKbd>⌘N</CommonKbd></CommonButton>
  </div>
</template>

<script setup lang="ts">
import {
  CommonButton,
  CommonCollapsible,
  CommonCollapsibleContent,
  CommonCollapsibleTrigger,
} from '#ui-kit/common';
</script>

<template>
  <CommonCollapsible class="w-72" :default-open="true">
    <CommonCollapsibleTrigger as-child
      ><CommonButton variant="outline">Advanced options</CommonButton></CommonCollapsibleTrigger
    >
    <CommonCollapsibleContent class="text-muted-foreground pt-2"
      >Connect timeout, keepalive and session limits.</CommonCollapsibleContent
    >
  </CommonCollapsible>
</template>

<script setup lang="ts">
import {
  CommonButton,
  CommonTooltip,
  CommonTooltipContent,
  CommonTooltipProvider,
  CommonTooltipTrigger,
} from '../../common';
</script>

<template>
  <CommonTooltipProvider>
    <CommonTooltip>
      <CommonTooltipTrigger as-child
        ><CommonButton variant="outline">Hover me</CommonButton></CommonTooltipTrigger
      >
      <CommonTooltipContent>Run statement (⌘↩)</CommonTooltipContent>
    </CommonTooltip>
  </CommonTooltipProvider>
</template>

<script setup lang="ts">
import { SearchIcon } from '@lucide/vue';

import {
  CommonInputGroup,
  CommonInputGroupAddon,
  CommonInputGroupButton,
  CommonInputGroupInput,
  CommonInputGroupText,
  CommonInputGroupTextarea,
} from '#ui-kit/common';
</script>

<template>
  <div class="flex w-96 flex-col gap-2">
    <CommonInputGroup>
      <CommonInputGroupAddon><SearchIcon /></CommonInputGroupAddon>
      <CommonInputGroupInput placeholder="Search tables" />
      <CommonInputGroupAddon align="inline-end"
        ><CommonInputGroupButton>Go</CommonInputGroupButton></CommonInputGroupAddon
      >
    </CommonInputGroup>
    <CommonInputGroup>
      <CommonInputGroupTextarea placeholder="Comment" />
      <CommonInputGroupAddon align="block-end"
        ><CommonInputGroupText>0 / 120</CommonInputGroupText></CommonInputGroupAddon
      >
    </CommonInputGroup>
  </div>
</template>

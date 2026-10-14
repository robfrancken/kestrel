<script setup lang="ts">
import { CommonResizableHandle, CommonResizablePanel, CommonResizablePanelGroup } from '#ui-kit/common';
</script>

<template>
  <CommonResizablePanelGroup direction="horizontal" class="h-24 w-96 rounded-md border">
    <CommonResizablePanel :default-size="40" class="flex items-center justify-center"
      >Sidebar</CommonResizablePanel
    >
    <CommonResizableHandle with-handle />
    <CommonResizablePanel class="flex items-center justify-center">Editor</CommonResizablePanel>
  </CommonResizablePanelGroup>
</template>

<script setup lang="ts">
import {
  CommonCommand,
  CommonCommandDialog,
  CommonCommandEmpty,
  CommonCommandGroup,
  CommonCommandInput,
  CommonCommandItem,
  CommonCommandList,
  CommonCommandSeparator,
  CommonCommandShortcut,
} from '#ui-kit/common';
</script>

<template>
  <div class="w-80">
    <CommonCommand class="rounded-md border">
      <CommonCommandInput placeholder="Type a command" />
      <CommonCommandList>
        <CommonCommandEmpty>No results.</CommonCommandEmpty>
        <CommonCommandGroup heading="Query">
          <CommonCommandItem value="run"
            >Run statement<CommonCommandShortcut>⌘↩</CommonCommandShortcut></CommonCommandItem
          >
          <CommonCommandItem value="format"
            >Format<CommonCommandShortcut>⌥⇧F</CommonCommandShortcut></CommonCommandItem
          >
        </CommonCommandGroup>
        <CommonCommandSeparator />
        <CommonCommandGroup heading="Window">
          <CommonCommandItem value="new-window">New window</CommonCommandItem>
        </CommonCommandGroup>
      </CommonCommandList>
    </CommonCommand>
    <CommonCommandDialog :open="false" />
  </div>
</template>

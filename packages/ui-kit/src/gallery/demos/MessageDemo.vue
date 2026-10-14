<script setup lang="ts">
import {
  CommonMessage,
  CommonMessageAvatar,
  CommonMessageContent,
  CommonMessageFooter,
  CommonMessageGroup,
  CommonMessageHeader,
} from '#ui-kit/common';
</script>

<template>
  <CommonMessageGroup class="w-96">
    <CommonMessage>
      <CommonMessageAvatar>AC</CommonMessageAvatar>
      <CommonMessageContent>
        <CommonMessageHeader>Acme CI</CommonMessageHeader>
        Your export is ready.
        <CommonMessageFooter>12:04</CommonMessageFooter>
      </CommonMessageContent>
    </CommonMessage>
  </CommonMessageGroup>
</template>

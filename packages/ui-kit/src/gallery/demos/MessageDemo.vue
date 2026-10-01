<script setup lang="ts">
import {
  CommonMessage,
  CommonMessageAvatar,
  CommonMessageContent,
  CommonMessageFooter,
  CommonMessageGroup,
  CommonMessageHeader,
} from '../../common';
</script>

<template>
  <CommonMessageGroup class="w-96">
    <CommonMessage>
      <CommonMessageAvatar>FT</CommonMessageAvatar>
      <CommonMessageContent>
        <CommonMessageHeader>FreeTable</CommonMessageHeader>
        Your export is ready.
        <CommonMessageFooter>12:04</CommonMessageFooter>
      </CommonMessageContent>
    </CommonMessage>
  </CommonMessageGroup>
</template>

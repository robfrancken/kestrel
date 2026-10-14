<script setup lang="ts">
import { CommonBubble, CommonBubbleContent, CommonBubbleGroup, CommonBubbleReactions } from '#ui-kit/common';
</script>

<template>
  <CommonBubbleGroup class="w-80">
    <CommonBubble><CommonBubbleContent>The export finished in 3.4 s.</CommonBubbleContent></CommonBubble>
    <CommonBubble align="end">
      <CommonBubbleContent>Thanks!</CommonBubbleContent>
      <CommonBubbleReactions>👍</CommonBubbleReactions>
    </CommonBubble>
  </CommonBubbleGroup>
</template>

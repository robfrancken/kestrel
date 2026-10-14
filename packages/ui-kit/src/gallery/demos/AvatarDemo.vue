<script setup lang="ts">
import { CommonAvatar, CommonAvatarFallback, CommonAvatarImage } from '#ui-kit/common';

const pixel =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1" fill="#2563eb"/></svg>',
  );
</script>

<template>
  <div class="flex gap-2">
    <CommonAvatar
      ><CommonAvatarImage :src="pixel" alt="Pixel" /><CommonAvatarFallback
        >PX</CommonAvatarFallback
      ></CommonAvatar
    >
    <CommonAvatar><CommonAvatarFallback>SU</CommonAvatarFallback></CommonAvatar>
  </div>
</template>

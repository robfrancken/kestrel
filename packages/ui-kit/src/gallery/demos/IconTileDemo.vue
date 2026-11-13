<script setup lang="ts">
import { CircleCheck, CircleX, Code, Database, Folder, Globe } from '@lucide/vue';

import { CommonIconTile } from '#ui-kit/common/icon-tile';
</script>

<template>
  <div class="flex flex-wrap items-center gap-3">
    <CommonIconTile :size="40"><Database aria-hidden="true" /></CommonIconTile>
    <CommonIconTile :size="40"><Code aria-hidden="true" /></CommonIconTile>
    <CommonIconTile :size="40"><Globe aria-hidden="true" /></CommonIconTile>
    <CommonIconTile tone="success" :size="30"><CircleCheck aria-hidden="true" /></CommonIconTile>
    <CommonIconTile tone="danger"><CircleX aria-hidden="true" /></CommonIconTile>
    <CommonIconTile :size="44"><Folder aria-hidden="true" /></CommonIconTile>
  </div>
</template>

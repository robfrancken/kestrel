<script setup lang="ts">
import { CircleCheck, CircleX, Database, Folder } from '@lucide/vue';

import { CommonIconTile } from '#ui-kit/common/icon-tile';
import { ACCENTED_APPLETS } from '#ui-kit/lib/accents';
</script>

<template>
  <div class="flex flex-wrap items-center gap-3">
    <CommonIconTile v-for="applet in ACCENTED_APPLETS" :key="applet" :applet="applet" :size="40">
      <Database aria-hidden="true" />
    </CommonIconTile>
    <CommonIconTile tone="success" :size="30"><CircleCheck aria-hidden="true" /></CommonIconTile>
    <CommonIconTile tone="danger"><CircleX aria-hidden="true" /></CommonIconTile>
    <CommonIconTile :size="44"><Folder aria-hidden="true" /></CommonIconTile>
  </div>
</template>

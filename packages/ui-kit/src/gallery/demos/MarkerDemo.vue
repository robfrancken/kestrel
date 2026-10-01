<script setup lang="ts">
import { ClockIcon } from '@lucide/vue';

import { CommonMarker, CommonMarkerContent, CommonMarkerIcon } from '../../common';
</script>

<template>
  <CommonMarker variant="border" class="w-80">
    <CommonMarkerIcon><ClockIcon /></CommonMarkerIcon>
    <CommonMarkerContent>Query finished in 120 ms</CommonMarkerContent>
  </CommonMarker>
</template>

<script setup lang="ts">
import { CommonSlider } from '#ui-kit/common';
import { CommonConfigProvider } from '#ui-kit/common/config-provider';
</script>

<template>
  <!-- Right to left: the slider fills from the right. -->
  <CommonConfigProvider dir="rtl">
    <CommonSlider :default-value="[40]" :max="100" :step="1" class="w-64" />
  </CommonConfigProvider>
</template>

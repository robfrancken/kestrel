<script setup lang="ts">
import { CommonLabel, CommonRadioGroup, CommonRadioGroupItem } from '#ui-kit/common';
</script>

<template>
  <CommonRadioGroup default-value="lf">
    <div class="flex items-center gap-2">
      <CommonRadioGroupItem id="gallery-lf" value="lf" /><CommonLabel for="gallery-lf">LF</CommonLabel>
    </div>
    <div class="flex items-center gap-2">
      <CommonRadioGroupItem id="gallery-crlf" value="crlf" /><CommonLabel for="gallery-crlf"
        >CRLF</CommonLabel
      >
    </div>
  </CommonRadioGroup>
</template>

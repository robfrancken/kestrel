<script setup lang="ts">
import { CommonNativeSelect, CommonNativeSelectOptGroup, CommonNativeSelectOption } from '../../common';
</script>

<template>
  <CommonNativeSelect class="w-56">
    <CommonNativeSelectOptGroup label="Engines">
      <CommonNativeSelectOption value="postgres">PostgreSQL</CommonNativeSelectOption>
      <CommonNativeSelectOption value="sqlite">SQLite</CommonNativeSelectOption>
    </CommonNativeSelectOptGroup>
  </CommonNativeSelect>
</template>

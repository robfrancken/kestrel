<script setup lang="ts">
import {
  CommonInput,
  CommonNativeSelect,
  CommonNativeSelectOptGroup,
  CommonNativeSelectOption,
} from '#ui-kit/common';
</script>

<template>
  <!-- Beside an input, as in a form: both stand at the control height, and the select's descenders show. -->
  <div class="flex flex-wrap items-center gap-2">
    <CommonInput class="w-48" placeholder="Display name" data-testid="gallery.native-select.input" />
    <CommonNativeSelect class="w-56" data-testid="gallery.native-select.select">
      <CommonNativeSelectOptGroup label="Engines">
        <CommonNativeSelectOption value="postgres">PostgreSQL</CommonNativeSelectOption>
        <CommonNativeSelectOption value="sqlite">SQLite</CommonNativeSelectOption>
      </CommonNativeSelectOptGroup>
      <CommonNativeSelectOption value="system">System (English)</CommonNativeSelectOption>
    </CommonNativeSelect>
  </div>
</template>

<script setup lang="ts">
import {
  CommonNumberField,
  CommonNumberFieldContent,
  CommonNumberFieldDecrement,
  CommonNumberFieldIncrement,
  CommonNumberFieldInput,
} from '#ui-kit/common';
</script>

<template>
  <CommonNumberField :default-value="8" :min="2" :max="32" class="w-40">
    <CommonNumberFieldContent>
      <CommonNumberFieldDecrement />
      <CommonNumberFieldInput />
      <CommonNumberFieldIncrement />
    </CommonNumberFieldContent>
  </CommonNumberField>
</template>

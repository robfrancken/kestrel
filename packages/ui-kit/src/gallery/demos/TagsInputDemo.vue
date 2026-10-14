<script setup lang="ts">
import {
  CommonTagsInput,
  CommonTagsInputInput,
  CommonTagsInputItem,
  CommonTagsInputItemDelete,
  CommonTagsInputItemText,
} from '#ui-kit/common';
</script>

<template>
  <CommonTagsInput :default-value="['public', 'sales']" class="w-80">
    <CommonTagsInputItem v-for="schema in ['public', 'sales']" :key="schema" :value="schema">
      <CommonTagsInputItemText />
      <CommonTagsInputItemDelete />
    </CommonTagsInputItem>
    <CommonTagsInputInput placeholder="Add schema" />
  </CommonTagsInput>
</template>

<script setup lang="ts">
import { CommonTabs, CommonTabsContent, CommonTabsList, CommonTabsTrigger } from '#ui-kit/common';
</script>

<template>
  <div class="flex flex-col gap-6">
    <CommonTabs default-value="data" class="w-96">
      <CommonTabsList>
        <CommonTabsTrigger value="data">Data</CommonTabsTrigger>
        <CommonTabsTrigger value="structure">Structure</CommonTabsTrigger>
      </CommonTabsList>
      <CommonTabsContent value="data">1,000 rows</CommonTabsContent>
      <CommonTabsContent value="structure">8 columns</CommonTabsContent>
    </CommonTabs>
    <CommonTabs default-value="data" class="w-96">
      <CommonTabsList variant="segmented">
        <CommonTabsTrigger value="data">Data</CommonTabsTrigger>
        <CommonTabsTrigger value="structure">Structure</CommonTabsTrigger>
      </CommonTabsList>
      <CommonTabsContent value="data">1,000 rows</CommonTabsContent>
      <CommonTabsContent value="structure">8 columns</CommonTabsContent>
    </CommonTabs>
  </div>
</template>

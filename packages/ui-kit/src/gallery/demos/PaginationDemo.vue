<script setup lang="ts">
import {
  CommonPagination,
  CommonPaginationContent,
  CommonPaginationEllipsis,
  CommonPaginationFirst,
  CommonPaginationItem,
  CommonPaginationLast,
  CommonPaginationNext,
  CommonPaginationPrevious,
} from '#ui-kit/common';
</script>

<template>
  <CommonPagination v-slot="{ page }" :items-per-page="10" :total="120" :default-page="2">
    <CommonPaginationContent v-slot="{ items }">
      <CommonPaginationFirst />
      <CommonPaginationPrevious />
      <template v-for="(item, index) in items" :key="index">
        <CommonPaginationItem
          v-if="item.type === 'page'"
          :value="item.value"
          :is-active="item.value === page"
          >{{ item.value }}</CommonPaginationItem
        >
        <CommonPaginationEllipsis v-else :index="index" />
      </template>
      <CommonPaginationNext />
      <CommonPaginationLast />
    </CommonPaginationContent>
  </CommonPagination>
</template>

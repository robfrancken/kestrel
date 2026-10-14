<script setup lang="ts">
import {
  CommonTable,
  CommonTableBody,
  CommonTableCaption,
  CommonTableCell,
  CommonTableEmpty,
  CommonTableFooter,
  CommonTableHead,
  CommonTableHeader,
  CommonTableRow,
} from '#ui-kit/common';
</script>

<template>
  <CommonTable class="w-[32rem]">
    <CommonTableCaption>Recent queries</CommonTableCaption>
    <CommonTableHeader>
      <CommonTableRow
        ><CommonTableHead>Query</CommonTableHead
        ><CommonTableHead class="text-right">Duration</CommonTableHead></CommonTableRow
      >
    </CommonTableHeader>
    <CommonTableBody>
      <CommonTableRow
        ><CommonTableCell>select * from orders</CommonTableCell
        ><CommonTableCell class="text-right">120 ms</CommonTableCell></CommonTableRow
      >
      <CommonTableEmpty :colspan="2">No more queries.</CommonTableEmpty>
    </CommonTableBody>
    <CommonTableFooter>
      <CommonTableRow
        ><CommonTableCell>Total</CommonTableCell
        ><CommonTableCell class="text-right">120 ms</CommonTableCell></CommonTableRow
      >
    </CommonTableFooter>
  </CommonTable>
</template>

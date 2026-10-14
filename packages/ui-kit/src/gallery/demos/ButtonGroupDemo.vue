<script setup lang="ts">
import {
  CommonButton,
  CommonButtonGroup,
  CommonButtonGroupSeparator,
  CommonButtonGroupText,
} from '#ui-kit/common';
</script>

<template>
  <CommonButtonGroup>
    <CommonButtonGroupText>Rows</CommonButtonGroupText>
    <CommonButton variant="outline">Previous</CommonButton>
    <CommonButtonGroupSeparator />
    <CommonButton variant="outline">Next</CommonButton>
  </CommonButtonGroup>
</template>

<script setup lang="ts">
import {
  CommonSelect,
  CommonSelectContent,
  CommonSelectGroup,
  CommonSelectItem,
  CommonSelectItemText,
  CommonSelectLabel,
  CommonSelectScrollDownButton,
  CommonSelectScrollUpButton,
  CommonSelectSeparator,
  CommonSelectTrigger,
  CommonSelectValue,
} from '#ui-kit/common';
</script>

<template>
  <CommonSelect default-value="postgres">
    <CommonSelectTrigger class="w-48"><CommonSelectValue placeholder="Engine" /></CommonSelectTrigger>
    <CommonSelectContent>
      <CommonSelectScrollUpButton />
      <CommonSelectGroup>
        <CommonSelectLabel>Engines</CommonSelectLabel>
        <CommonSelectItem value="postgres">PostgreSQL</CommonSelectItem>
        <CommonSelectItem value="mysql"><CommonSelectItemText>MySQL</CommonSelectItemText></CommonSelectItem>
      </CommonSelectGroup>
      <CommonSelectSeparator />
      <CommonSelectScrollDownButton />
    </CommonSelectContent>
  </CommonSelect>
</template>

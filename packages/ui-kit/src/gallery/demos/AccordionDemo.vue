<script setup lang="ts">
import {
  CommonAccordion,
  CommonAccordionContent,
  CommonAccordionItem,
  CommonAccordionTrigger,
} from '#ui-kit/common';
</script>

<template>
  <CommonAccordion type="single" collapsible default-value="ssh" class="w-72">
    <CommonAccordionItem value="ssh">
      <CommonAccordionTrigger>SSH tunnel</CommonAccordionTrigger>
      <CommonAccordionContent>Reach the database through one or more bastion hosts.</CommonAccordionContent>
    </CommonAccordionItem>
    <CommonAccordionItem value="tls">
      <CommonAccordionTrigger>TLS</CommonAccordionTrigger>
      <CommonAccordionContent>Verify the server certificate.</CommonAccordionContent>
    </CommonAccordionItem>
  </CommonAccordion>
</template>

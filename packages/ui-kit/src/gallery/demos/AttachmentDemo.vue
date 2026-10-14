<script setup lang="ts">
import { FileIcon, XIcon } from '@lucide/vue';

import {
  CommonAttachment,
  CommonAttachmentAction,
  CommonAttachmentActions,
  CommonAttachmentContent,
  CommonAttachmentDescription,
  CommonAttachmentGroup,
  CommonAttachmentMedia,
  CommonAttachmentTitle,
  CommonAttachmentTrigger,
} from '#ui-kit/common';
</script>

<template>
  <CommonAttachmentGroup class="w-80">
    <CommonAttachment>
      <CommonAttachmentMedia><FileIcon /></CommonAttachmentMedia>
      <CommonAttachmentContent>
        <CommonAttachmentTitle>backup.sql</CommonAttachmentTitle>
        <CommonAttachmentDescription>2.4 MB</CommonAttachmentDescription>
      </CommonAttachmentContent>
      <CommonAttachmentActions>
        <CommonAttachmentAction aria-label="Remove"><XIcon /></CommonAttachmentAction>
      </CommonAttachmentActions>
      <CommonAttachmentTrigger aria-label="Open backup.sql" />
    </CommonAttachment>
  </CommonAttachmentGroup>
</template>

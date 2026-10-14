<script setup lang="ts">
import {
  CommonMessageScroller,
  CommonMessageScrollerButton,
  CommonMessageScrollerContent,
  CommonMessageScrollerItem,
  CommonMessageScrollerProvider,
  CommonMessageScrollerViewport,
} from '#ui-kit/common';
</script>

<template>
  <CommonMessageScrollerProvider>
    <CommonMessageScroller class="h-32 w-80 rounded-md border">
      <CommonMessageScrollerViewport>
        <CommonMessageScrollerContent>
          <CommonMessageScrollerItem v-for="n in 8" :key="n" :message-id="`m${n}`" class="p-2"
            >Message {{ n }}</CommonMessageScrollerItem
          >
        </CommonMessageScrollerContent>
      </CommonMessageScrollerViewport>
      <CommonMessageScrollerButton />
    </CommonMessageScroller>
  </CommonMessageScrollerProvider>
</template>

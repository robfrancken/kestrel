<script setup lang="ts">
import { CommonButton, CommonPopover, CommonPopoverContent, CommonPopoverTrigger } from '@suite/ui-kit';
import { Bell } from '@lucide/vue';
import { onBeforeUnmount, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';

import { useNotificationsStore } from '../stores/notifications';
import NotificationsList from './NotificationsList.vue';

// The status bar's bell (suite principles §7): the unread count, and the list in a popover.
const store = useNotificationsStore();
const { t } = useI18n();
onMounted(() => store.bells++);
onBeforeUnmount(() => store.bells--);
</script>

<template>
  <CommonPopover :open="store.open" @update:open="(open: boolean) => (store.open = open)">
    <CommonPopoverTrigger as-child>
      <CommonButton
        size="xs"
        variant="ghost"
        class="h-5 gap-1 px-1.5"
        :aria-label="
          store.unread > 0 ? t('notifications.bellUnread', { count: store.unread }) : t('notifications.bell')
        "
        :title="t('notifications.command.show')"
        data-testid="notifications.bell"
      >
        <Bell class="size-3.5" />
        <span
          v-if="store.unread > 0"
          class="bg-accent-soft text-accent-strong text-caption min-w-4 rounded-full px-1 text-center leading-4 font-medium tabular-nums"
          data-testid="notifications.bell.count"
          >{{ store.unread }}</span
        >
      </CommonButton>
    </CommonPopoverTrigger>
    <CommonPopoverContent class="w-80 p-0" align="end" side="top" data-testid="notifications.popover">
      <NotificationsList />
    </CommonPopoverContent>
  </CommonPopover>
</template>

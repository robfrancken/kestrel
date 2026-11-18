<script setup lang="ts">
import { CommonPopover, CommonPopoverContent, CommonPopoverTrigger } from '@suite/ui-kit';
import { Bell } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import SidebarLink from '#app/shell/components/SidebarLink.vue';
import { useNotificationsStore } from '../stores/notifications';
import NotificationsList from './NotificationsList.vue';

// The sidebar's Notifications line (suite principles §7, UI-10), between Search and Settings on every screen: the word
// and the unread count, or, collapsed, the bell with a dot while something is unread. It opens the list in a popover.
defineProps<{ collapsed: boolean }>();
const store = useNotificationsStore();
const { t } = useI18n();
const label = computed(() =>
  store.unread > 0 ? t('notifications.bellUnread', { count: store.unread }) : t('notifications.bell'),
);

// Opening lands on the newest notification, or on the popover when there's none: the first control, Mark all as read,
// would open its tooltip over the list.
function focusNewest(event: Event): void {
  event.preventDefault();
  const popover = event.target as HTMLElement;
  (popover.querySelector<HTMLElement>('button[data-testid^="notifications.item."]') ?? popover).focus();
}
</script>

<template>
  <CommonPopover :open="store.open" @update:open="(open: boolean) => (store.open = open)">
    <CommonPopoverTrigger as-child>
      <SidebarLink
        :label="t('notifications.bell')"
        :icon="Bell"
        :collapsed="collapsed"
        :aria-label="label"
        data-testid="shell.nav.notifications"
      >
        <span
          v-if="store.unread > 0"
          class="bg-accent-soft text-accent-strong text-caption ml-auto min-w-4 rounded-full px-1 text-center leading-4 font-medium tabular-nums"
          data-testid="notifications.bell.count"
          >{{ store.unread }}</span
        >
        <template #badge>
          <span
            v-if="store.unread > 0"
            class="bg-accent-strong ring-frame absolute -top-0.5 -right-0.5 size-2 rounded-full ring-2"
            data-testid="notifications.bell.dot"
          />
        </template>
      </SidebarLink>
    </CommonPopoverTrigger>
    <CommonPopoverContent
      class="w-[400px] max-w-[calc(100vw-2rem)] p-0"
      side="right"
      align="end"
      data-testid="notifications.popover"
      @open-auto-focus="focusNewest"
    >
      <NotificationsList />
    </CommonPopoverContent>
  </CommonPopover>
</template>

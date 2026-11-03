<script setup lang="ts">
import { NOTIFICATIONS_KEPT, type SuiteNotification } from '@suite/contracts';
import {
  CommonButton,
  CommonTooltip,
  CommonTooltipContent,
  CommonTooltipProvider,
  CommonTooltipTrigger,
} from '@suite/ui-kit';
import { ChevronRight, CircleAlert, CircleCheck, Info } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { openNotification } from '../composables/notifications';
import { useNotificationsStore } from '../stores/notifications';

// The notification list (suite principles §7): newest first, with level, title, body and how long ago, as plain text.
// An entry with a link opens it in this window and is marked read, and shows a chevron (UI clarity audit 2, item 24);
// Mark all read clears the count everywhere.
const ctx = useShell();
const store = useNotificationsStore();
const { t } = useI18n();

const ICONS = { info: Info, success: CircleCheck, error: CircleAlert } as const;

/** "3 min ago", from the minutes since it was posted. */
function ago(at: string): string {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 60_000));
  if (minutes < 1) return t('notifications.justNow');
  if (minutes < 60) return t('notifications.minutesAgo', { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('notifications.hoursAgo', { count: hours });
  return new Date(at).toLocaleDateString();
}

function choose(notification: SuiteNotification): void {
  if (notification.link !== null) openNotification(ctx, notification);
  else void store.markRead(ctx.core, [notification.id]).catch(() => undefined);
}

/** Mark all read's tooltip (UI clarity, pass 2): how many it marks, or why it's off. */
const markAllTip = computed(() =>
  store.unread === 0
    ? t('notifications.markAllNone')
    : t('notifications.markAllTip', { count: store.unread }, store.unread),
);
</script>

<template>
  <section class="grid" data-testid="notifications.list">
    <header class="border-line-faint flex items-center gap-2 border-b px-3 py-2">
      <h2 class="text-text flex-1 text-lg font-semibold">{{ t('notifications.title') }}</h2>
      <CommonTooltipProvider :delay-duration="400">
        <CommonTooltip>
          <CommonTooltipTrigger as-child>
            <CommonButton
              size="xs"
              variant="ghost"
              class="disabled:pointer-events-auto"
              :disabled="store.unread === 0"
              data-testid="notifications.markAllRead"
              @click="store.markRead(ctx.core)"
              >{{ t('notifications.markAllRead') }}</CommonButton
            >
          </CommonTooltipTrigger>
          <CommonTooltipContent data-testid="notifications.markAllRead.tooltip">{{
            markAllTip
          }}</CommonTooltipContent>
        </CommonTooltip>
      </CommonTooltipProvider>
    </header>
    <p v-if="store.items.length === 0" class="text-text-2 p-4 text-center text-sm">
      {{ t('notifications.empty', { count: NOTIFICATIONS_KEPT }) }}
    </p>
    <ol v-else class="max-h-96 overflow-y-auto">
      <li
        v-for="notification in store.items"
        :key="notification.id"
        class="border-line-faint border-b last:border-b-0"
      >
        <button
          type="button"
          class="hover:bg-surface-3 focus-visible:ring-accent-ring grid w-full grid-cols-[auto_1fr_auto] gap-x-2 px-3 py-2 text-left text-sm focus-visible:ring-2 focus-visible:outline-none"
          :class="notification.read ? 'text-text-2' : 'text-text'"
          :data-testid="`notifications.item.${notification.id}`"
          @click="choose(notification)"
        >
          <component
            :is="ICONS[notification.level]"
            class="mt-0.5 size-4"
            :class="notification.level === 'error' ? 'text-danger' : 'text-text-2'"
            :aria-label="t(`notifications.level.${notification.level}`)"
          />
          <span class="grid min-w-0">
            <span class="truncate" :class="notification.read ? '' : 'font-medium'">{{
              notification.title
            }}</span>
            <span v-if="notification.body" class="text-text-2 line-clamp-2 text-xs break-words">{{
              notification.body
            }}</span>
            <time class="text-text-3 text-xs" :datetime="notification.at">{{ ago(notification.at) }}</time>
          </span>
          <span
            v-if="notification.link !== null"
            class="text-text-3 self-center"
            :data-testid="`notifications.item.${notification.id}.opens`"
          >
            <ChevronRight class="size-4" aria-hidden="true" />
            <span class="sr-only">{{ t('notifications.opens') }}</span>
          </span>
        </button>
      </li>
    </ol>
  </section>
</template>

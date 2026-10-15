<script setup lang="ts">
import type { SuiteNotification } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { CircleAlert, CircleCheck, Info } from '@lucide/vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { openNotification } from '../composables/notifications';
import { useNotificationsStore } from '../stores/notifications';

// The notification list (suite principles §7): newest first, with level, title, body and how long ago, as plain text.
// An entry with a link opens it in this window and is marked read; Mark all read clears the count everywhere.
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
</script>

<template>
  <section class="grid" data-testid="notifications.list">
    <header class="border-line-faint flex items-center gap-2 border-b px-3 py-2">
      <h2 class="text-text flex-1 text-lg font-semibold">{{ t('notifications.title') }}</h2>
      <CommonButton
        size="xs"
        variant="ghost"
        :disabled="store.unread === 0"
        data-testid="notifications.markAllRead"
        @click="store.markRead(ctx.core)"
        >{{ t('notifications.markAllRead') }}</CommonButton
      >
    </header>
    <p v-if="store.items.length === 0" class="text-text-2 p-4 text-center text-sm">
      {{ t('notifications.empty') }}
    </p>
    <ol v-else class="max-h-96 overflow-y-auto">
      <li
        v-for="notification in store.items"
        :key="notification.id"
        class="border-line-faint border-b last:border-b-0"
      >
        <button
          type="button"
          class="hover:bg-surface-3 focus-visible:ring-accent-ring grid w-full grid-cols-[auto_1fr] gap-x-2 px-3 py-2 text-left text-sm focus-visible:ring-2 focus-visible:outline-none"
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
        </button>
      </li>
    </ol>
  </section>
</template>

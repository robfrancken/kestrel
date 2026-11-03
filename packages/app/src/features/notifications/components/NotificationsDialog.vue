<script setup lang="ts">
import { CommonDialog, CommonDialogContent, CommonDialogDescription, CommonDialogTitle } from '@suite/ui-kit';
import { NOTIFICATIONS_KEPT } from '@suite/contracts';
import { useI18n } from 'vue-i18n';

import { useNotificationsStore } from '../stores/notifications';
import NotificationsList from './NotificationsList.vue';

// notifications.show with no bell on screen (the welcome view has no status bar): the same list, as a dialog.
const store = useNotificationsStore();
const { t } = useI18n();
</script>

<template>
  <CommonDialog :open="store.open && store.bells === 0" @update:open="(open: boolean) => (store.open = open)">
    <CommonDialogContent class="gap-0 p-0 sm:max-w-md" data-testid="notifications.dialog">
      <CommonDialogTitle class="sr-only">{{ t('notifications.title') }}</CommonDialogTitle>
      <CommonDialogDescription class="sr-only">{{
        t('notifications.empty', { count: NOTIFICATIONS_KEPT })
      }}</CommonDialogDescription>
      <NotificationsList />
    </CommonDialogContent>
  </CommonDialog>
</template>

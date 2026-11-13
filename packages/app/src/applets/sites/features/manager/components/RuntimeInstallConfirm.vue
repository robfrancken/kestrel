<script setup lang="ts">
import {
  CommonAlertDialog,
  CommonAlertDialogContent,
  CommonAlertDialogDescription,
  CommonAlertDialogFooter,
  CommonAlertDialogHeader,
  CommonAlertDialogTitle,
  CommonButton,
} from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { megabytes, runtimeName } from '../composables/runtimes';
import { useManagedStore } from '../stores/managed';

// Before any download (local sites Phase 3 plan §3.1): what it is, how big, where it comes from and under which
// licence, and that {brand} checks it before unpacking anything. Download is the default button: plain buttons, as the
// alert dialog's own Cancel would take the focus on open, and its own buttons close it before their click runs.
const { t, locale } = useI18n();
const store = useManagedStore();

function focusDownload(event: Event): void {
  event.preventDefault();
  document.querySelector<HTMLElement>('[data-testid="sites.runtimes.confirm"]')?.focus();
}
</script>

<template>
  <CommonAlertDialog
    :open="store.asking !== null"
    @update:open="(open: boolean) => !open && (store.asking = null)"
  >
    <CommonAlertDialogContent
      v-if="store.asking"
      data-testid="sites.runtimes.confirm.dialog"
      @open-auto-focus="focusDownload"
    >
      <CommonAlertDialogHeader>
        <CommonAlertDialogTitle>{{
          t('sites.runtimes.confirm.title', { name: runtimeName(t, store.asking.runtime) })
        }}</CommonAlertDialogTitle>
        <CommonAlertDialogDescription>{{
          t('sites.runtimes.confirm.body', {
            size: megabytes(store.asking.runtime.size, locale),
            host: store.asking.runtime.host,
            licence: store.asking.runtime.licence,
          })
        }}</CommonAlertDialogDescription>
      </CommonAlertDialogHeader>
      <CommonAlertDialogFooter>
        <CommonButton
          variant="secondary"
          data-testid="sites.runtimes.confirm.cancel"
          @click="store.asking = null"
          >{{ t('sites.runtimes.cancel') }}</CommonButton
        >
        <CommonButton data-testid="sites.runtimes.confirm" @click="store.confirm()">{{
          t('sites.runtimes.confirm.download')
        }}</CommonButton>
      </CommonAlertDialogFooter>
    </CommonAlertDialogContent>
  </CommonAlertDialog>
</template>

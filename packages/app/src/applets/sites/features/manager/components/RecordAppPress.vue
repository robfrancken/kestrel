<script setup lang="ts">
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
} from '@suite/ui-kit';
import { shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { manager, tryCore } from '../composables/context';
import { useRequestsStore } from '../stores/requests';

// Record queries, logs and mail (capture and snapshot design §4.5): the one press that turns a site's app side on. It
// says what happens first (the recorder runs in the site's PHP processes while {brand} runs them, which restart, and
// nothing in the project changes), and only its confirmation sends `explained: true`: nothing else in the app does.
const props = defineProps<{ siteId: string; siteName: string }>();
const { t } = useI18n();
const store = useRequestsStore();
const open = shallowRef(false);
const busy = shallowRef(false);

async function confirm(): Promise<void> {
  busy.value = true;
  try {
    const done = await tryCore('sites.requests.error.mode', async () => {
      await manager().core.capture.mode.set({ siteId: props.siteId, mode: 'full', explained: true });
      return true;
    });
    if (done) {
      open.value = false;
      await store.readMode(props.siteId);
    }
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <CommonButton size="sm" variant="outline" data-testid="sites.requests.recordApp" @click="open = true">
    {{ t('sites.requests.recordApp') }}
  </CommonButton>
  <CommonDialog :open="open" @update:open="(value: boolean) => (open = value)">
    <CommonDialogContent class="sm:max-w-md" data-testid="sites.requests.recordApp.dialog">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('sites.requests.recordAppTitle', { name: siteName }) }}</CommonDialogTitle>
        <CommonDialogDescription>{{
          t('sites.requests.recordAppExplained', { name: siteName })
        }}</CommonDialogDescription>
      </CommonDialogHeader>
      <CommonDialogFooter>
        <CommonButton
          variant="secondary"
          data-testid="sites.requests.recordApp.cancel"
          @click="open = false"
          >{{ t('sites.requests.cancel') }}</CommonButton
        >
        <CommonButton
          :disabled-reason="busy ? t('sites.why.busy') : undefined"
          data-testid="sites.requests.recordApp.confirm"
          @click="confirm"
          >{{ t('sites.requests.recordAppConfirm') }}</CommonButton
        >
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>

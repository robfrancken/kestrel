<script setup lang="ts">
import { toSuiteError, type SuiteError } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { useShell } from '#app/shell/use-shell';
import { refKey, useScratchpadsStore } from '../stores/scratchpads';
import type { WorkbenchTab } from '../stores/tabs';

// A scratchpad's tab (run-code design §6). A shared one says it saves only on request.
const props = defineProps<{ tab: WorkbenchTab }>();
const { t } = useI18n();
const shell = useShell();
const scratchpads = useScratchpadsStore();
const loaded = shallowRef(false);
const failure = shallowRef<SuiteError | null>(null);

watch(
  () => refKey(props.tab.ref),
  () => {
    loaded.value = false;
    failure.value = null;
    scratchpads.load(props.tab.ref).then(
      () => (loaded.value = true),
      (error: unknown) => (failure.value = toSuiteError(error)),
    );
  },
  { immediate: true },
);

function close(): void {
  void shell.commands.execute('code.closeTab', { tabId: props.tab.id }).catch(() => undefined);
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" data-testid="code.scratchpad">
    <div
      v-if="tab.ref.source === 'shared'"
      class="bg-surface-2 text-text-2 border-line border-b px-3 py-1 text-xs"
      role="status"
      data-testid="code.scratchpad.readOnly"
    >
      {{ t('code.scratchpad.sharedBanner') }}
    </div>
    <div v-if="failure" class="grid gap-2 p-3" data-testid="code.scratchpad.loadFailed">
      <ErrorBlock :error="failure" :title="t('code.error.load')" />
      <CommonButton
        variant="outline"
        size="sm"
        class="justify-self-start"
        data-testid="code.scratchpad.loadFailed.close"
        @click="close"
        >{{ t('code.tabs.close') }}</CommonButton
      >
    </div>
  </div>
</template>

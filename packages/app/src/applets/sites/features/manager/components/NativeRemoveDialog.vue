<script setup lang="ts">
import {
  CommonButton,
  CommonCheckbox,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonInput,
  CommonLabel,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { nativeName } from '../composables/native';
import { useNativeStore } from '../stores/native';

// Remove a native instance (local sites Phase 3 plan §3.3): it stops and {brand} forgets it, keeping its data folder.
// Deleting the data too is destructive: Remove waits until the instance's id is typed, and the core then asks its
// destructive rung.
const { t } = useI18n();
const store = useNativeStore();
const data = shallowRef(false);
const typed = shallowRef('');
watch(
  () => store.removing?.id,
  () => {
    data.value = false;
    typed.value = '';
  },
);

const service = computed(() => store.removing);
const ready = computed(() => service.value !== null && (!data.value || typed.value === service.value.id));
const busy = computed(() => service.value !== null && store.busy.has(service.value.id));
// Why Remove is off (UI clarity, pass 2), the first reason that holds: its tooltip says so.
const why = computed(() => {
  const shown = service.value;
  if (shown === null) return undefined;
  if (data.value && typed.value !== shown.id)
    return t('sites.native.removeDialog.why.typed', { id: shown.id });
  return busy.value ? t('sites.native.why.busy') : undefined;
});

function submit(): void {
  if (ready.value && !busy.value) void store.remove(data.value, typed.value);
}
</script>

<template>
  <CommonDialog :open="service !== null" @update:open="(open: boolean) => !open && (store.removing = null)">
    <CommonDialogContent v-if="service" class="sm:max-w-md" data-testid="sites.native.remove.dialog">
      <CommonDialogHeader>
        <CommonDialogTitle>{{
          t('sites.native.removeDialog.title', { name: nativeName(t, service) })
        }}</CommonDialogTitle>
        <CommonDialogDescription>{{ t('sites.native.removeDialog.description') }}</CommonDialogDescription>
      </CommonDialogHeader>
      <form class="grid gap-3" @submit.prevent="submit">
        <div class="flex items-center gap-2">
          <CommonCheckbox
            id="sites-native-remove-data"
            :model-value="data"
            data-testid="sites.native.remove.data"
            @update:model-value="(on: boolean | 'indeterminate') => (data = on === true)"
          />
          <CommonLabel for="sites-native-remove-data">{{ t('sites.native.removeDialog.data') }}</CommonLabel>
        </div>
        <div v-if="data" class="grid gap-1.5">
          <CommonLabel for="sites-native-remove-typed">{{
            t('sites.native.removeDialog.typed', { id: service.id })
          }}</CommonLabel>
          <CommonInput
            id="sites-native-remove-typed"
            v-model="typed"
            size="form"
            autocomplete="off"
            spellcheck="false"
            maxlength="64"
            class="font-mono"
            data-testid="sites.native.remove.typed"
          />
        </div>
      </form>
      <CommonDialogFooter>
        <CommonButton
          variant="secondary"
          data-testid="sites.native.remove.cancel"
          @click="store.removing = null"
          >{{ t('sites.native.removeDialog.cancel') }}</CommonButton
        >
        <CommonButton
          :variant="data ? 'destructive' : 'default'"
          :disabled-reason="why"
          data-testid="sites.native.remove.confirm"
          @click="submit"
          >{{
            t(data ? 'sites.native.removeDialog.deleteData' : 'sites.native.removeDialog.confirm')
          }}</CommonButton
        >
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>

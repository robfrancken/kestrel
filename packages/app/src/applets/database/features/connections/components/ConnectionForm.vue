<script setup lang="ts">
import { toFtError, type FtError } from '@suite/contracts';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonSeparator,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '../../../../../shared/components/ErrorBlock.vue';
import { useConnectionsStore } from '../../../../../shell/stores/connections';
import { plain } from '../../../../../shell/stores/workspace';
import { useCore, useShell } from '../../../../../shell/use-shell';
import { validateDraft } from '../composables/validation';
import { useConnectionDraftStore } from '../stores/draft';
import { useConnectionsUiStore } from '../stores/ui';
import DriverFields from './form/DriverFields.vue';
import EnginePicker from './form/EnginePicker.vue';
import IdentitySection from './form/IdentitySection.vue';
import TlsSection from './form/TlsSection.vue';

// The connection form, for creating and editing (WP 1.11 scope item 2). Save goes through connections.save and the
// result goes into the shell's connections store.
const ui = useConnectionsUiStore();
const store = useConnectionDraftStore();
const connections = useConnectionsStore();
const core = useCore();
const ctx = useShell();
const { t } = useI18n();

const loadError = shallowRef<FtError | null>(null);
const saveError = shallowRef<FtError | null>(null);
const saving = shallowRef(false);

watch(
  () => ui.form,
  async (request) => {
    loadError.value = null;
    saveError.value = null;
    if (!request) {
      store.reset();
      return;
    }
    try {
      await store.start(core, request);
    } catch (error) {
      loadError.value = toFtError(error);
    }
  },
  { immediate: true },
);

const errors = computed(() => (store.draft && store.driver ? validateDraft(store.draft, store.driver) : {}));
const valid = computed(() => store.draft !== null && Object.keys(errors.value).length === 0);
const editing = computed(() => store.original !== null);
const usesTls = computed(() => store.driver?.defaultPort !== null && store.driver !== null);

async function save(): Promise<void> {
  if (!store.draft || !valid.value || saving.value) return;
  saving.value = true;
  saveError.value = null;
  try {
    const original = store.original;
    const config = await core.connections.save({
      draft: { ...plain(store.draft), ...(original ? { id: original.id, order: original.order } : {}) },
    });
    connections.upsert(config);
    ctx.toasts.show({ kind: 'success', title: t('connections.form.saved', { name: config.name }) });
    ui.closeForm();
  } catch (error) {
    saveError.value = toFtError(error);
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <CommonDialog :open="ui.form !== null" @update:open="(open: boolean) => !open && ui.closeForm()">
    <CommonDialogContent class="max-h-[90vh] overflow-y-auto sm:max-w-2xl" data-testid="connections.form">
      <CommonDialogHeader>
        <CommonDialogTitle>{{
          editing ? t('connections.form.editTitle') : t('connections.form.newTitle')
        }}</CommonDialogTitle>
        <CommonDialogDescription>{{ t('connections.form.description') }}</CommonDialogDescription>
      </CommonDialogHeader>
      <ErrorBlock v-if="loadError" :error="loadError" />
      <form
        v-else-if="store.draft"
        class="grid gap-4"
        data-testid="connections.form.body"
        @submit.prevent="save"
      >
        <EnginePicker />
        <IdentitySection :errors="errors" />
        <CommonSeparator />
        <DriverFields :errors="errors" />
        <template v-if="usesTls">
          <CommonSeparator />
          <TlsSection />
        </template>
        <ErrorBlock v-if="saveError" :error="saveError" data-testid="connections.form.saveError" />
      </form>
      <CommonDialogFooter>
        <CommonButton variant="outline" data-testid="connections.form.cancel" @click="ui.closeForm()">{{
          t('connections.form.cancel')
        }}</CommonButton>
        <CommonButton :disabled="!valid || saving" data-testid="connections.form.save" @click="save">{{
          t('connections.form.save')
        }}</CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>

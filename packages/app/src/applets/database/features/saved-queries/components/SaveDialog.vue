<script setup lang="ts">
import type { SavedQuery } from '@suite/contracts';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonInput,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
} from '@suite/ui-kit';
import { computed, onMounted, ref } from 'vue';

import { useConnectionsStore } from '#app/shell/stores/connections';

import { useSaveDialog } from '../composables/host';
import { folderOptions } from '../composables/library';

// "Save query" (WP 2.3 item 8): name, folder, and whether the query belongs to all connections or this one. Opened
// by savedQueries.saveDialog; with savedQueryId it updates that query.
const { feature, library, args, close } = useSaveDialog();
const t = (key: string, params?: Record<string, unknown>): string => feature.i18n.t(key, params);

const ROOT = '';
const existing = computed(() =>
  args.savedQueryId === undefined
    ? null
    : (library.queries.value.find((q) => q.id === args.savedQueryId) ?? null),
);
const name = ref('');
const folderId = ref(ROOT);
const scope = ref<'global' | 'connection'>('global');
const busy = ref(false);
const error = ref<string | null>(null);

const folders = computed(() => folderOptions(library.folders.value));
const connections = useConnectionsStore();
// The tab's connection by name; the generic label when it has none or isn't known.
const connectionName = computed(() =>
  args.connectionId === null ? null : (connections.byId(args.connectionId)?.name ?? null),
);
// UI clarity: why Save is disabled, or null when it isn't.
const saveBlocked = computed(() => {
  if (name.value.trim() === '') return t('saved-queries.save.nameFirst');
  return busy.value ? t('saved-queries.save.saving') : null;
});
const canSave = computed(() => saveBlocked.value === null);

onMounted(async () => {
  if (!library.loaded.value || args.savedQueryId !== undefined) await library.load();
  const query = existing.value;
  if (query) {
    name.value = query.name;
    folderId.value = query.folderId ?? ROOT;
    scope.value = query.connectionId === null ? 'global' : 'connection';
  }
});

async function save(): Promise<void> {
  if (!canSave.value) return;
  busy.value = true;
  error.value = null;
  const target = folderId.value === ROOT ? null : folderId.value;
  const query = existing.value;
  const order =
    query && query.folderId === target
      ? query.order
      : Math.max(-1, ...library.queries.value.filter((q) => q.folderId === target).map((q) => q.order)) + 1;
  try {
    const saved: SavedQuery = await feature.core.savedQueries.save({
      query: {
        ...(query ? { id: query.id } : {}),
        name: name.value.trim(),
        sql: args.sql,
        folderId: target,
        connectionId: scope.value === 'connection' ? args.connectionId : null,
        order,
      },
    });
    library.queries.value = [...library.queries.value.filter((q) => q.id !== saved.id), saved];
    feature.toasts.show({ kind: 'success', title: t('saved-queries.save.saved', { name: saved.name }) });
    close(saved);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
    busy.value = false;
  }
}

function onOpenChange(open: boolean): void {
  if (!open) close(null);
}
</script>

<template>
  <CommonDialog :open="true" @update:open="onOpenChange">
    <CommonDialogContent :show-close-button="false" class="sm:max-w-md" data-testid="saved-queries.save">
      <form class="flex flex-col gap-3" @submit.prevent="save">
        <CommonDialogHeader>
          <CommonDialogTitle>
            {{ existing ? t('saved-queries.save.updateTitle') : t('saved-queries.save.newTitle') }}
          </CommonDialogTitle>
          <CommonDialogDescription>{{ t('saved-queries.save.description') }}</CommonDialogDescription>
        </CommonDialogHeader>
        <div class="flex flex-col gap-1.5">
          <CommonLabel for="saved-queries-save-name">{{ t('saved-queries.save.name') }}</CommonLabel>
          <CommonInput
            id="saved-queries-save-name"
            v-model="name"
            size="form"
            autofocus
            data-testid="saved-queries.save.name"
          />
        </div>
        <div class="flex flex-col gap-1.5">
          <CommonLabel for="saved-queries-save-folder">{{ t('saved-queries.save.folder') }}</CommonLabel>
          <CommonNativeSelect
            id="saved-queries-save-folder"
            v-model="folderId"
            size="form"
            class="w-full"
            data-testid="saved-queries.save.folder"
          >
            <CommonNativeSelectOption :value="ROOT">{{
              t('saved-queries.topLevel')
            }}</CommonNativeSelectOption>
            <CommonNativeSelectOption v-for="option in folders" :key="option.id" :value="option.id">
              {{ option.label }}
            </CommonNativeSelectOption>
          </CommonNativeSelect>
        </div>
        <div class="flex flex-col gap-1.5">
          <CommonLabel for="saved-queries-save-scope">{{ t('saved-queries.save.scope') }}</CommonLabel>
          <CommonNativeSelect
            id="saved-queries-save-scope"
            v-model="scope"
            size="form"
            class="w-full"
            data-testid="saved-queries.save.scope"
          >
            <CommonNativeSelectOption value="global">{{
              t('saved-queries.save.scopeGlobal')
            }}</CommonNativeSelectOption>
            <CommonNativeSelectOption value="connection" :disabled="args.connectionId === null">
              {{
                connectionName
                  ? t('saved-queries.save.scopeNamed', { connection: connectionName })
                  : t('saved-queries.save.scopeConnection')
              }}
            </CommonNativeSelectOption>
          </CommonNativeSelect>
        </div>
        <p v-if="existing" class="text-muted-foreground text-xs" data-testid="saved-queries.save.replaceHelp">
          {{ t('saved-queries.save.replaceHelp') }}
        </p>
        <p v-if="error" class="text-destructive text-sm" role="alert" data-testid="saved-queries.save.error">
          {{ t('saved-queries.save.failed', { message: error }) }}
        </p>
        <CommonDialogFooter>
          <p
            v-if="saveBlocked"
            class="text-muted-foreground self-center text-xs sm:mr-auto"
            data-testid="saved-queries.save.disabledReason"
          >
            {{ saveBlocked }}
          </p>
          <CommonButton
            type="button"
            variant="secondary"
            data-testid="saved-queries.save.cancel"
            @click="close(null)"
          >
            {{ t('saved-queries.save.cancel') }}
          </CommonButton>
          <CommonButton
            type="submit"
            :disabled-reason="saveBlocked"
            data-testid="saved-queries.save.confirm"
            @click.prevent="save"
          >
            {{ existing ? t('saved-queries.save.replace') : t('saved-queries.save.confirm') }}
          </CommonButton>
        </CommonDialogFooter>
      </form>
    </CommonDialogContent>
  </CommonDialog>
</template>

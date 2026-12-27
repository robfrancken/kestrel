<script setup lang="ts">
import { CommonButton, CommonInput } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';

// A path field with a Browse button: the platform's open, save or directory dialog. The core reads or writes only what
// the user picked there (`grant`, ROB-99), so in the desktop app the field shows the pick and takes no typing. In
// browser mode the dialogs return nothing, so the path is typed. Every use is a real form's field (export, backup,
// restore, Run SQL file, the import's file): the form size, with Browse… as tall.
const props = withDefaults(
  defineProps<{
    id: string;
    testId: string;
    mode: 'open' | 'save' | 'directory';
    title: string;
    defaultPath?: string;
    filters?: { name: string; extensions: string[] }[];
    // What an open dialog grants the core (ROB-121): `true` to read the file, 'database' for a SQLite database file.
    grant?: true | 'database';
  }>(),
  { grant: true, defaultPath: undefined, filters: undefined },
);
const model = defineModel<string>({ required: true });
const { t } = useI18n();
const ctx = useShell();

async function browse(): Promise<void> {
  const filters = props.filters ? { filters: props.filters } : {};
  let picked: string | null;
  if (props.mode === 'save') {
    picked = await ctx.platform.saveFile({
      title: props.title,
      ...(props.defaultPath ? { defaultPath: props.defaultPath } : {}),
      ...filters,
      grant: true,
    });
  } else if (props.mode === 'directory') {
    picked = await ctx.platform.openDirectory({ title: props.title, grant: true });
  } else {
    picked =
      (await ctx.platform.openFile({ title: props.title, ...filters, grant: props.grant }))?.[0] ?? null;
  }
  if (picked) model.value = picked;
}
</script>

<template>
  <div class="flex min-w-0 gap-1.5">
    <CommonInput
      :id="props.id"
      v-model="model"
      size="form"
      class="min-w-0 flex-1 font-mono"
      :readonly="ctx.platform.isElectron"
      :placeholder="t('transfer.path.placeholder')"
      :data-testid="testId"
    />
    <CommonButton
      type="button"
      variant="outline"
      class="h-auto"
      :data-testid="`${testId}.browse`"
      @click="browse"
      >{{ t('transfer.path.browse') }}</CommonButton
    >
  </div>
</template>

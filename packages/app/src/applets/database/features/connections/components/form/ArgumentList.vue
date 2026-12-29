<script setup lang="ts">
import { PRE_CONNECT_LIMITS } from '@suite/contracts';
import { CommonButton, CommonInput } from '@suite/ui-kit';
import { ClipboardPaste, Plus, X } from '@lucide/vue';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { splitCommandLine } from '#app/applets/database/features/connections/composables/command-line';
import { useConnectionDraftStore } from '#app/applets/database/features/connections/stores/draft';
import { useShell } from '#app/shell/use-shell';

// The pre-connect command's arguments (database 1.x §7.1): one input per argument, each passed exactly as typed.
// "Paste a command line…" splits a pasted line into the command and the arguments for review; a line it can't split
// changes nothing.
const store = useConnectionDraftStore();
const ctx = useShell();
const { t } = useI18n();

const args = computed(() => store.draft?.preConnect?.args ?? []);
const pasteError = shallowRef<string | null>(null);
const base = 'connections.form.preConnect.args';
// UI clarity: why Add argument is disabled, or null when it isn't.
const addBlocked = computed(() =>
  args.value.length >= PRE_CONNECT_LIMITS.args
    ? t('connections.preConnect.maxArguments', { max: PRE_CONNECT_LIMITS.args })
    : null,
);

function edit(change: (list: string[]) => string[]): void {
  const command = store.draft?.preConnect;
  if (command) command.args = change([...command.args]);
}

async function paste(): Promise<void> {
  pasteError.value = null;
  const line = await ctx.dialogs.prompt({
    title: t('connections.preConnect.pasteTitle'),
    label: t('connections.preConnect.pasteLabel'),
    confirmLabel: t('connections.preConnect.pasteConfirm'),
  });
  if (line === null) return;
  const split = splitCommandLine(line);
  const command = store.draft?.preConnect;
  if ('error' in split) pasteError.value = t(`connections.preConnect.pasteError.${split.error}`);
  else if (split.args.length > PRE_CONNECT_LIMITS.args)
    pasteError.value = t('connections.preConnect.pasteError.tooMany', { max: PRE_CONNECT_LIMITS.args });
  else if (command) {
    command.command = split.command;
    command.args = split.args;
  }
}
</script>

<template>
  <div class="grid gap-1.5">
    <div v-for="(arg, index) in args" :key="index" class="flex gap-1.5">
      <CommonInput
        size="form"
        class="flex-1 font-mono"
        :model-value="arg"
        :maxlength="PRE_CONNECT_LIMITS.arg"
        :aria-label="t('connections.preConnect.argument', { n: index + 1 })"
        :data-testid="`${base}.${index}`"
        @update:model-value="(v) => edit((list) => list.map((a, i) => (i === index ? String(v) : a)))"
      />
      <CommonButton
        type="button"
        variant="ghost"
        size="icon-sm"
        :aria-label="t('connections.preConnect.removeArgument', { n: index + 1 })"
        :title="t('connections.preConnect.removeArgument', { n: index + 1 })"
        :data-testid="`${base}.${index}.remove`"
        @click="edit((list) => list.filter((_, i) => i !== index))"
      >
        <X class="size-3.5" />
      </CommonButton>
    </div>
    <div class="flex flex-wrap items-center gap-1.5">
      <CommonButton
        type="button"
        variant="outline"
        :disabled-reason="addBlocked"
        :data-testid="`${base}.add`"
        @click="edit((list) => [...list, ''])"
      >
        <Plus class="size-3.5" />{{ t('connections.preConnect.addArgument') }}
      </CommonButton>
      <CommonButton type="button" variant="outline" :data-testid="`${base}.paste`" @click="paste">
        <ClipboardPaste class="size-3.5" />{{ t('connections.preConnect.paste') }}
      </CommonButton>
      <p v-if="addBlocked" class="text-muted-foreground text-xs" :data-testid="`${base}.add.reason`">
        {{ addBlocked }}
      </p>
    </div>
    <p v-if="pasteError" class="text-destructive text-xs" role="alert" :data-testid="`${base}.pasteError`">
      {{ pasteError }}
    </p>
  </div>
</template>

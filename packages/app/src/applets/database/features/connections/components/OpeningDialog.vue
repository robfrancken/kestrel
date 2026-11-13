<script setup lang="ts">
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonSpinner,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { useShell } from '#app/shell/use-shell';
import { cancelOpening } from '../composables/open';
import { useOtherDialogOpen } from '../composables/other-dialog';
import { usePromptsStore } from '../composables/prompts';
import { useConnectionsUiStore } from '../stores/ui';
import { cloudGuidance } from '../cloud/validation';

// Progress while a connection opens (from `connection.state`), and the error with retry and edit actions
// (WP 1.11 scope item 4). Cancel, or closing the dialog, stops the open (database 1.x §7.1).
const ui = useConnectionsUiStore();
// A prompt the open is waiting for shows instead of the progress.
const prompts = usePromptsStore();
// A background open waits while another feature's dialog is open (Open Anything, the palette), like its prompts.
const otherDialog = useOtherDialogOpen(() => ui.opening?.background === true);
const ctx = useShell();
const { t } = useI18n();

// WP 5.19 (review of #522): the cloud tunnel's detail (the core sends an old Session Manager plugin's warning there)
// stays under the progress after the next state replaces it, for the rest of this attempt.
const tunnelNote = shallowRef<{ attempt: number; text: string } | null>(null);
watch(
  () => ui.opening,
  (opening) => {
    if (!opening || tunnelNote.value?.attempt !== opening.attempt) tunnelNote.value = null;
    if (opening?.state === 'tunnelConnecting' && opening.detail)
      tunnelNote.value = { attempt: opening.attempt, text: opening.detail };
  },
);
const shownTunnelNote = computed(() =>
  ui.opening && ui.opening.state !== 'tunnelConnecting' ? (tunnelNote.value?.text ?? null) : null,
);
const guidance = computed(() => cloudGuidance(ui.opening?.error));

function retry(): void {
  const id = ui.opening?.connectionId;
  if (id) void ctx.commands.execute('connections.open', { connectionId: id });
}

// A changed host key is never accepted from here: the user removes the old key on purpose (spec 01 §4.8).
function manageKnownHosts(): void {
  ui.opening = null;
  void ctx.commands.execute('connections.manageKnownHosts');
}

const shown = computed(
  () => ui.opening !== null && prompts.current === null && !(ui.opening.background && otherDialog.value),
);

// A double-click on a connection's name opens it on the first click; the second lands outside this dialog, which has
// just shown. That press belongs to the double-click, not to a wish to cancel: one within a double-click's time of the
// dialog showing is ignored.
const DOUBLE_CLICK_MS = 500;
let shownAt = 0;
watch(shown, (now) => {
  if (now) shownAt = Date.now();
});
function onPointerDownOutside(event: Event): void {
  if (Date.now() - shownAt < DOUBLE_CLICK_MS) event.preventDefault();
}

/** Closing the progress stops the open; closing an error only dismisses it. */
function dismiss(): void {
  if (ui.opening?.error) ui.opening = null;
  else void cancelOpening(ctx);
}

function edit(): void {
  const id = ui.opening?.connectionId;
  ui.opening = null;
  if (id) void ctx.commands.execute('connections.edit', { connectionId: id });
}
</script>

<template>
  <CommonDialog :open="shown" @update:open="(open: boolean) => !open && dismiss()">
    <CommonDialogContent
      v-if="ui.opening"
      class="sm:max-w-md"
      data-testid="connections.opening"
      @pointer-down-outside="onPointerDownOutside"
    >
      <CommonDialogHeader>
        <CommonDialogTitle>{{
          ui.opening.error
            ? t('connections.opening.failed', { name: ui.opening.name })
            : t('connections.opening.title', { name: ui.opening.name })
        }}</CommonDialogTitle>
        <CommonDialogDescription
          v-if="!ui.opening.error"
          class="flex items-center gap-2"
          data-testid="connections.opening.state"
        >
          <CommonSpinner class="size-3.5" />
          {{
            ui.opening.detail
              ? t('connections.opening.stateDetail', {
                  state: t(`connections.state.${ui.opening.state}`),
                  detail: ui.opening.detail,
                })
              : t(`connections.state.${ui.opening.state}`)
          }}
        </CommonDialogDescription>
      </CommonDialogHeader>
      <p
        v-if="shownTunnelNote"
        class="text-muted-foreground text-xs break-words"
        data-testid="connections.opening.tunnelNote"
      >
        {{ shownTunnelNote }}
      </p>
      <ErrorBlock
        v-if="ui.opening.error"
        :error="ui.opening.error"
        :hide-next-step="guidance !== null || ui.opening.error.code === 'SSH_HOST_KEY_MISMATCH'"
        data-testid="connections.opening.error"
      />
      <p v-if="guidance" class="text-muted-foreground text-sm" data-testid="connections.opening.cloudHint">
        {{ t(guidance) }}
      </p>
      <div
        v-if="ui.opening.error?.code === 'SSH_HOST_KEY_MISMATCH'"
        class="text-muted-foreground grid gap-2 text-sm"
        data-testid="connections.opening.hint"
      >
        <p>{{ t('connections.opening.hostKeyChanged') }}</p>
        <CommonButton
          variant="outline"
          class="justify-self-start"
          data-testid="connections.opening.manageKnownHosts"
          @click="manageKnownHosts"
          >{{ t('connections.command.manageKnownHosts') }}</CommonButton
        >
      </div>
      <CommonDialogFooter v-if="!ui.opening.error">
        <CommonButton
          variant="secondary"
          data-testid="connections.opening.cancel"
          @click="cancelOpening(ctx)"
          >{{ t('connections.opening.cancel') }}</CommonButton
        >
      </CommonDialogFooter>
      <CommonDialogFooter v-else>
        <CommonButton variant="outline" data-testid="connections.opening.edit" @click="edit">{{
          t('connections.opening.edit')
        }}</CommonButton>
        <CommonButton data-testid="connections.opening.retry" @click="retry">{{
          t('connections.opening.retry')
        }}</CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>

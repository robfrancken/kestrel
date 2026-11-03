<script setup lang="ts">
import type { DeviceFlow } from '@suite/contracts';
import { CommonButton, CommonDialogFooter, CommonSpinner } from '@suite/ui-kit';
import { Check, Copy, ExternalLink } from '@lucide/vue';
import { shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { errorText } from '#app/shared/error-text';
import { useShell } from '#app/shell/use-shell';
import { formatTime } from '../composables/labels';

// The device flow's code (review design §4.1): Geist Mono 20 px, announced, with Copy and Open GitHub or GitLab (the
// verification page in the user's own browser), and the waiting line until the core says how it ended. `kt` words it
// for the kind of code host (signInText).
defineProps<{
  flow: DeviceFlow;
  slowDown: boolean;
  kt: (key: string, params?: Record<string, unknown>) => string;
}>();
const emit = defineEmits<{ cancel: [] }>();
const ctx = useShell();
const { t } = useI18n();
const copied = shallowRef(false);

async function copyCode(code: string): Promise<void> {
  await ctx.platform.clipboard.writeText(code);
  copied.value = true;
}

async function openHost(url: string, failed: string): Promise<void> {
  try {
    await ctx.platform.openExternal(url);
  } catch (cause) {
    ctx.toasts.show({
      kind: 'error',
      title: failed,
      ...(cause instanceof Error ? { description: errorText(cause, ctx.i18n) } : {}),
    });
  }
}
</script>

<template>
  <div class="grid gap-3" data-testid="accounts.signIn.flow">
    <p class="text-sm">{{ kt('codeHelp') }}</p>
    <div class="bg-surface-1 border-line flex items-center gap-3 rounded-xl border p-3">
      <div class="grid flex-1 gap-0.5">
        <span id="accounts-sign-in-code-label" class="text-text-2 text-xs">{{
          t('accounts.signIn.codeLabel')
        }}</span>
        <p
          role="status"
          class="font-mono text-[20px] leading-7 tracking-wider select-all"
          aria-labelledby="accounts-sign-in-code-label"
          data-testid="accounts.signIn.code"
        >
          {{ flow.userCode }}
        </p>
      </div>
      <CommonButton variant="outline" data-testid="accounts.signIn.copy" @click="copyCode(flow.userCode)">
        <Check v-if="copied" class="size-3.5" /><Copy v-else class="size-3.5" />
        {{ copied ? t('accounts.signIn.copied') : t('accounts.signIn.copy') }}
      </CommonButton>
      <CommonButton
        data-testid="accounts.signIn.open"
        @click="openHost(flow.verificationUri, kt('openFailed'))"
      >
        <ExternalLink class="size-3.5" />{{ kt('open') }}
      </CommonButton>
    </div>
    <p
      class="text-text-2 flex items-center gap-2 text-sm"
      role="status"
      data-testid="accounts.signIn.waiting"
    >
      <CommonSpinner class="size-3.5" />
      {{ slowDown ? kt('slowDown') : kt('waiting') }}
    </p>
    <p class="text-text-2 text-xs">
      {{ t('accounts.signIn.expires', { time: formatTime(flow.expiresAt) }) }}
    </p>
    <CommonDialogFooter>
      <CommonButton variant="outline" data-testid="accounts.signIn.cancel" @click="emit('cancel')">{{
        t('accounts.signIn.cancel')
      }}</CommonButton>
    </CommonDialogFooter>
  </div>
</template>

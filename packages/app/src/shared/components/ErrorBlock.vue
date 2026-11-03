<script setup lang="ts">
import type { SuiteError } from '@suite/contracts';
import { CommonAlert, CommonAlertDescription, CommonAlertTitle, CommonButton } from '@suite/ui-kit';
import { Copy, FolderSearch, LogIn, Network } from '@lucide/vue';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShellInternal } from '#app/shell/use-shell';
import { nextStep, toolSettingsSection } from '../error-text';

// A SuiteError as the user should see it: the message, the database's own words in monospace, the hint and the
// engine code, with a copy button (spec 03 §8). An optional title says what failed ("Couldn't load history") above
// the message. A connection the egress gate refused (EGRESS_DENIED) also offers the Network ledger (suite
// principles §3.2), which the network feature's catalog words. Under the message goes what to do next: the core's
// hint, else the step for the code (shared/error-text); a caller that words its own guidance beside the block passes
// hideNextStep. ACCOUNT_REQUIRED also offers the accounts feature's sign-in, for the host it names; a missing tool
// whose path is a setting offers that Settings section (02 §5.az).
const props = defineProps<{ error: SuiteError; title?: string; hideNextStep?: boolean }>();
const shell = useShellInternal();
const { t } = useI18n();
const copied = shallowRef(false);
const i18n = { t: (key: string, values?: Record<string, unknown>) => t(key, values ?? {}) };
const step = computed(() => (props.hideNextStep ? null : nextStep(props.error, i18n)));
const toolSection = computed(() => {
  const section = toolSettingsSection(props.error);
  return section !== null && shell.featureContext.commands.exists('settings.open') ? section : null;
});
const canSignIn = computed(
  () => props.error.code === 'ACCOUNT_REQUIRED' && shell.featureContext.commands.exists('accounts.signIn'),
);

async function copy(): Promise<void> {
  const e = props.error;
  const lines = [
    props.title,
    e.message,
    e.detail,
    e.hint,
    e.engineCode ? `(${e.code}, ${e.engineCode})` : `(${e.code})`,
  ].filter(Boolean);
  await shell.platform.clipboard.writeText(lines.join('\n'));
  copied.value = true;
}

function openLedger(): void {
  void shell.featureContext.commands.execute('settings.open', { section: 'network' });
}

function locateTool(): void {
  void shell.featureContext.commands.execute('settings.open', { section: toolSection.value });
}

function signIn(): void {
  const host = props.error.data?.['host'];
  void shell.featureContext.commands.execute('accounts.signIn', typeof host === 'string' ? { host } : {});
}
</script>

<template>
  <CommonAlert variant="destructive" data-testid="shared.errorBlock">
    <CommonAlertTitle class="flex items-start gap-2">
      <span class="flex-1" :data-testid="title ? undefined : 'shared.errorBlock.message'">{{
        title ?? error.message
      }}</span>
      <CommonButton
        size="icon-xs"
        variant="ghost"
        :aria-label="copied ? t('shell.error.copied') : t('shell.error.copy')"
        data-testid="shared.errorBlock.copy"
        @click="copy"
      >
        <Copy class="size-3" />
      </CommonButton>
    </CommonAlertTitle>
    <CommonAlertDescription class="grid gap-1">
      <p v-if="title" data-testid="shared.errorBlock.message">{{ error.message }}</p>
      <pre
        v-if="error.detail"
        class="font-mono text-xs whitespace-pre-wrap"
        data-testid="shared.errorBlock.detail"
        >{{ error.detail }}</pre>
      <p v-if="error.hint" data-testid="shared.errorBlock.hint">{{ error.hint }}</p>
      <p v-else-if="step" data-testid="shared.errorBlock.nextStep">{{ step }}</p>
      <CommonButton
        v-if="error.code === 'EGRESS_DENIED'"
        size="xs"
        variant="outline"
        class="justify-self-start"
        data-testid="shared.errorBlock.openLedger"
        @click="openLedger"
      >
        <Network />{{ t('network.openLedger') }}
      </CommonButton>
      <CommonButton
        v-if="toolSection"
        size="xs"
        variant="outline"
        class="justify-self-start"
        data-testid="shared.errorBlock.locateTool"
        @click="locateTool"
      >
        <FolderSearch />{{ t('shell.error.locateTool') }}
      </CommonButton>
      <CommonButton
        v-if="canSignIn"
        size="xs"
        variant="outline"
        class="justify-self-start"
        data-testid="shared.errorBlock.signIn"
        @click="signIn"
      >
        <LogIn />{{ t('shell.error.signIn') }}
      </CommonButton>
      <p class="text-xs opacity-70" data-testid="shared.errorBlock.code">
        {{
          error.engineCode
            ? t('shell.error.codeWithEngine', { code: error.code, engineCode: error.engineCode })
            : error.code
        }}
      </p>
    </CommonAlertDescription>
  </CommonAlert>
</template>

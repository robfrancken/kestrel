<script setup lang="ts">
import {
  toSuiteError,
  type ConnectionDraft,
  type SuiteError,
  type SecretKey,
  type TestResult,
} from '@suite/contracts';
import {
  CommonAlert,
  CommonAlertDescription,
  CommonButton,
  CommonInput,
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

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { plain } from '#app/shell/stores/workspace';
import { useCore, useShell } from '#app/shell/use-shell';
import { openConnection } from '../composables/open';
import { createSecretBag, provideSecretBag } from '../composables/secrets';
import { importUrl } from '../composables/url-paste';
import { fieldKeyOf, validateDraft } from '../composables/validation';
import { sendable, useConnectionDraftStore } from '../stores/draft';
import { useConnectionsUiStore } from '../stores/ui';
import CloudTunnelSection from '../cloud/CloudTunnelSection.vue';
import { useCloudForm } from '../cloud/form';
import SignInSection from '../cloud/SignInSection.vue';
import { useCloudFormStore } from '../cloud/store';
import ToolStatus from '../cloud/ToolStatus.vue';
import { tunnelAllowed } from '../cloud/rules';
import { CLOUD_ERRORS_SHOWN_AT_ONCE, cloudFieldKeyOf } from '../cloud/validation';
import DriverFields from './form/DriverFields.vue';
import EnginePicker from './form/EnginePicker.vue';
import IdentitySection from './form/IdentitySection.vue';
import SshSection from './form/SshSection.vue';
import StartupSection from './form/StartupSection.vue';
import TlsSection from './form/TlsSection.vue';
import TestSteps from './TestSteps.vue';

// The connection form, for creating and editing (WP 1.11 scope item 2). Save goes through connections.save and the
// result goes into the shell's connections store.
const ui = useConnectionsUiStore();
const store = useConnectionDraftStore();
const connections = useConnectionsStore();
const core = useCore();
const ctx = useShell();
const { t } = useI18n();

// Typed secrets live here, for this form only (composables/secrets.ts).
const bag = createSecretBag();
provideSecretBag(bag);
// The cloud tunnel and sign-in (WP 5.19): their checks, and the fields the core refused (cloud/form.ts).
const cloud = useCloudForm(bag);
const cloudStore = useCloudFormStore();

const loadError = shallowRef<SuiteError | null>(null);
const warnings = shallowRef<string[]>([]);
const urlOpen = shallowRef(false);
const urlText = shallowRef('');
const urlError = shallowRef<string | null>(null);
const saveError = shallowRef<SuiteError | null>(null);
const saving = shallowRef(false);
const testing = shallowRef(false);
const testResult = shallowRef<TestResult | null>(null);
const testError = shallowRef<SuiteError | null>(null);
// Fields the user has typed in or left; only their errors show (validation.ts, fieldKeyOf).
const touched = shallowRef<ReadonlySet<string>>(new Set());

watch(
  () => ui.form,
  async (request) => {
    loadError.value = null;
    saveError.value = null;
    warnings.value = request?.warnings ?? [];
    testResult.value = null;
    testError.value = null;
    urlOpen.value = false;
    urlText.value = '';
    urlError.value = null;
    touched.value = new Set();
    bag.reset();
    if (!request) {
      store.reset();
      return;
    }
    try {
      await store.start(ctx.core, request);
      cloud.start();
      // Quick connect hands over a password; it goes to the bag, never a store.
      for (const [key, value] of Object.entries(ui.takeSecrets() ?? {}) as [SecretKey, string][])
        bag.set(key, value);
    } catch (error) {
      loadError.value = toSuiteError(error);
    }
  },
  { immediate: true },
);

const errors = computed(() => ({
  ...(store.draft && store.driver ? validateDraft(store.draft, store.driver, store.envRows) : {}),
  ...cloud.errors.value,
}));
// The core's refusals of cloud fields show until the field changes; errors that follow from another choice show at once.
const shownErrors = computed(() => ({
  ...Object.fromEntries(
    Object.entries(errors.value).filter(
      ([key]) => touched.value.has(key) || CLOUD_ERRORS_SHOWN_AT_ONCE.includes(key),
    ),
  ),
  ...cloudStore.refused,
}));
const valid = computed(() => store.draft !== null && Object.keys(errors.value).length === 0);
// UI clarity: why Test and Save are disabled, or null when they aren't (or the form is still loading). Untouched fields
// don't show their errors yet, so the reason counts them all.
const formBlocked = computed(() => {
  if (store.draft === null) return loadError.value ? t('connections.form.blocked.notLoaded') : null;
  const count = Object.keys(errors.value).length;
  return count > 0 ? t('connections.form.blocked.invalid', { count }, count) : null;
});
const editing = computed(() => store.original !== null);
const usesTls = computed(() => store.driver?.defaultPort !== null && store.driver !== null);

/** The validation key of the control an event came from, or null. */
function keyOf(event: Event): string | null {
  const control = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-testid]') : null;
  const testId = control?.dataset['testid'];
  return fieldKeyOf(testId) ?? cloudFieldKeyOf(testId);
}

function touch(event: Event): void {
  const key = keyOf(event);
  if (key !== null && !touched.value.has(key)) touched.value = new Set([...touched.value, key]);
}

/** Typing touches the field and clears the core's refusal of it. */
function edit(event: Event): void {
  touch(event);
  const key = keyOf(event);
  if (key !== null) cloudStore.forget(key);
}

async function applyUrl(url: string): Promise<void> {
  urlError.value = null;
  try {
    warnings.value = await importUrl(core, store, bag, url);
    urlOpen.value = false;
    urlText.value = '';
  } catch (error) {
    urlError.value = toSuiteError(error).message;
    urlOpen.value = true;
  }
}

/** The draft as the core wants it, with the secrets to write. */
function outgoing(): ConnectionDraft {
  const original = store.original;
  const secrets = bag.toDraft({
    stored: original?.storedSecrets ?? [],
    policyOf: (key) => store.policyOf(key),
    stillValid: (key) => store.stillValid(key),
  });
  // Database 1.x §7.1: while the command provides the password, the stored one is kept, whatever the field says.
  if (store.passwordFromCommand) delete secrets.dbPassword;
  return {
    ...plain(sendable(store.draft as NonNullable<typeof store.draft>)),
    ...(original ? { id: original.id, order: original.order } : {}),
    ...(Object.keys(secrets).length > 0 ? { secrets } : {}),
  };
}

/** Tries the form as it is, with the secrets typed so far (WP 1.11 scope item 3). Nothing is saved. */
async function test(): Promise<void> {
  if (!store.draft || !valid.value || testing.value) return;
  testing.value = true;
  testResult.value = null;
  testError.value = null;
  cloudStore.forget();
  try {
    const typed = bag.typed();
    const original = store.original;
    testResult.value = await ctx.core.connections.test({
      draft: {
        ...plain(sendable(store.draft)),
        ...(original ? { id: original.id, order: original.order } : {}),
        ...(Object.keys(typed).length > 0 ? { secrets: typed } : {}),
      },
    });
  } catch (error) {
    cloudStore.refuse(error);
    testError.value = toSuiteError(error);
  } finally {
    testing.value = false;
  }
}

/** Quick connect's confirmation: save, then open in this window. */
async function saveAndConnect(): Promise<void> {
  const id = await save();
  if (id) await openConnection(ctx, id);
}

/** Saving deletes a stored secret whose policy became "ask every time": the user confirms that first. */
async function confirmAskDeletes(draft: ConnectionDraft): Promise<boolean> {
  const count = Object.entries(draft.secrets ?? {}).filter(
    ([key, value]) => value === null && store.policyOf(key as SecretKey) === 'ask',
  ).length;
  if (count === 0) return true;
  return ctx.dialogs.confirm({
    title: t('connections.secret.askConfirm.title', { count }, count),
    message: t('connections.secret.askConfirm.message', { count }, count),
    confirmLabel: t('connections.secret.askConfirm.confirm', { count }, count),
    destructive: true,
  });
}

async function save(): Promise<string | null> {
  if (!store.draft || !valid.value || saving.value) return null;
  const draft = outgoing();
  // Busy before the confirm: Enter and a click while it is open would otherwise queue a second one, and a second save.
  saving.value = true;
  try {
    if (!(await confirmAskDeletes(draft))) return null;
    saveError.value = null;
    cloudStore.forget();
    const config = await core.connections.save({ draft });
    bag.reset();
    connections.upsert(config);
    ctx.toasts.show({ kind: 'success', title: t('connections.form.saved', { name: config.name }) });
    ui.closeForm();
    return config.id;
  } catch (error) {
    cloudStore.refuse(error);
    saveError.value = toSuiteError(error);
    return null;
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
        @input="edit"
        @focusout="touch"
      >
        <div class="flex items-start gap-2">
          <EnginePicker />
          <CommonButton
            type="button"
            variant="ghost"
            class="ml-auto"
            :aria-expanded="urlOpen"
            data-testid="connections.form.importUrl"
            @click="urlOpen = !urlOpen"
            >{{ t('connections.form.importUrl') }}</CommonButton
          >
        </div>
        <div v-if="urlOpen" class="grid gap-1">
          <div class="flex gap-1.5">
            <CommonInput
              v-model="urlText"
              class="flex-1"
              :placeholder="t('connections.form.urlPlaceholder')"
              :aria-label="t('connections.form.importUrl')"
              data-testid="connections.form.importUrl.input"
              @keydown.enter.prevent="applyUrl(urlText)"
            />
            <CommonButton
              type="button"
              data-testid="connections.form.importUrl.apply"
              @click="applyUrl(urlText)"
              >{{ t('connections.form.importUrlApply') }}</CommonButton
            >
          </div>
          <p v-if="urlError" class="text-destructive text-xs" data-testid="connections.form.importUrl.error">
            {{ urlError }}
          </p>
        </div>
        <CommonAlert v-if="warnings.length > 0" data-testid="connections.form.warnings">
          <CommonAlertDescription>
            <ul class="list-disc pl-4">
              <li v-for="warning in warnings" :key="warning">{{ warning }}</li>
            </ul>
          </CommonAlertDescription>
        </CommonAlert>
        <CommonAlert v-if="store.weak" variant="destructive" data-testid="connections.form.weakSecrets">
          <CommonAlertDescription>{{ t('connections.form.weakSecrets') }}</CommonAlertDescription>
        </CommonAlert>
        <IdentitySection :errors="shownErrors" />
        <CommonSeparator />
        <DriverFields :errors="shownErrors" @import-url="applyUrl" />
        <SignInSection :errors="shownErrors" />
        <template v-if="usesTls">
          <CommonSeparator />
          <TlsSection />
          <CommonSeparator />
          <SshSection :errors="shownErrors" />
          <CloudTunnelSection v-if="tunnelAllowed(store.draft, store.driver)" :errors="shownErrors" />
        </template>
        <ToolStatus :tools="cloud.tools.value" />
        <CommonSeparator />
        <StartupSection :errors="shownErrors" />
        <TestSteps :result="testResult" :error="testError" />
        <ErrorBlock v-if="saveError" :error="saveError" data-testid="connections.form.saveError" />
      </form>
      <CommonDialogFooter>
        <p
          v-if="formBlocked"
          class="text-muted-foreground self-center text-xs"
          data-testid="connections.form.disabledReason"
        >
          {{ formBlocked }}
        </p>
        <CommonButton
          variant="outline"
          class="mr-auto"
          :disabled="!valid || testing"
          :disabled-reason="formBlocked"
          data-testid="connections.form.test"
          @click="test"
          >{{ testing ? t('connections.form.testing') : t('connections.form.test') }}</CommonButton
        >
        <CommonButton variant="outline" data-testid="connections.form.cancel" @click="ui.closeForm()">{{
          t('connections.form.cancel')
        }}</CommonButton>
        <CommonButton
          :variant="ui.form?.quickConnect ? 'outline' : 'default'"
          :disabled="!valid || saving"
          :disabled-reason="formBlocked"
          data-testid="connections.form.save"
          @click="save"
          >{{ t('connections.form.save') }}</CommonButton
        >
        <CommonButton
          v-if="ui.form?.quickConnect"
          :disabled="!valid || saving"
          :disabled-reason="formBlocked"
          data-testid="connections.form.saveAndConnect"
          @click="saveAndConnect"
          >{{ t('connections.form.saveAndConnect') }}</CommonButton
        >
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>

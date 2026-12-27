<script setup lang="ts">
import {
  toSuiteError,
  type ConnectionDraft,
  type SuiteError,
  type SecretKey,
  type TestResult,
} from '@suite/contracts';
import {
  CommonButton,
  CommonCard,
  CommonIconTile,
  CommonInput,
  CommonLabel,
  CommonMoreFold,
  CommonNotice,
  CommonPageHeader,
} from '@suite/ui-kit';
import { Check, Lock, Plus, Zap } from '@lucide/vue';
import { computed, onMounted, shallowRef, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { plain } from '#app/shell/stores/workspace';
import { useCore, useShell } from '#app/shell/use-shell';
import { openConnection } from '../composables/open';
import { createSecretBag, provideSecretBag } from '../composables/secrets';
import { importUrl } from '../composables/url-paste';
import { fieldKeyOf, validateDraft } from '../composables/validation';
import { fillFromEnv } from '../composables/env-fill';
import { linkConnection, linkToWindowProject } from '../composables/project-link';
import { fillsMore, sendable, useConnectionDraftStore } from '../stores/draft';
import { useConnectionsUiStore } from '../stores/ui';
import CloudTunnelSection from '../cloud/CloudTunnelSection.vue';
import { useCloudForm } from '../cloud/form';
import SignInSection from '../cloud/SignInSection.vue';
import { useCloudFormStore } from '../cloud/store';
import ToolStatus from '../cloud/ToolStatus.vue';
import { signInKinds, signInUpFront, tunnelAllowed } from '../cloud/rules';
import { CLOUD_ERRORS_SHOWN_AT_ONCE, cloudFieldKeyOf } from '../cloud/validation';
import DriverFields from './form/DriverFields.vue';
import EnginePicker from './form/EnginePicker.vue';
import EnvFillNotice from './form/EnvFillNotice.vue';
import EnvironmentField from './form/EnvironmentField.vue';
import IdentitySection from './form/IdentitySection.vue';
import SshSection from './form/SshSection.vue';
import StartupSection from './form/StartupSection.vue';
import TlsSection from './form/TlsSection.vue';
import TestSteps from './TestSteps.vue';

// The connection form, for creating and editing (WP 1.11 scope item 2), as a page of the start page (board NebAdd):
// "← Databases", the title and one line about pasting a URL; the kind of database as a row of cards; one card with the
// fields in the board's rows (Name, Host, Port; Database, User, Password), the SSH switch, the environment's cards and
// "More", whose chips name what's in it. Sign-in and the cloud tunnel fold under More too, unless the connection came
// with one or the engine or host makes a cloud sign-in the obvious choice. The footer: the test's outcome and where the
// password goes on the left, Test, Save and the main action, Save and open, on the right. Save goes through
// connections.save and the result goes into the shell's connections store.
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

// A page, not a dialog: it takes focus when it opens, so the keyboard starts at its top (WelcomeView.vue gives it back).
const page = useTemplateRef<HTMLElement>('page');
onMounted(() => page.value?.focus());

const loadError = shallowRef<SuiteError | null>(null);
const warnings = shallowRef<string[]>([]);
const urlOpen = shallowRef(false);
const moreOpen = shallowRef(false);
/** Whether the connection came with a cloud sign-in or tunnel: those stay up front, where the user found them. */
const opened = shallowRef({ signIn: false, tunnel: false });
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
    moreOpen.value = false;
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
      if (request.fromUrl) showFilled();
      cloud.start();
      opened.value = { signIn: Boolean(store.draft?.auth), tunnel: Boolean(store.draft?.tunnel) };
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
/** "← Databases", or the connection the form opened in front of, which closing it shows again. */
const back = computed(() => {
  const behind = ui.returnTo === null ? null : connections.byId(ui.returnTo);
  return behind ? t('connections.form.backTo', { name: behind.name }) : t('connections.form.back');
});
const usesTls = computed(() => store.driver?.defaultPort !== null && store.driver !== null);
/**
 * A database in a file (SQLite, DuckDB): no host, password or network steps, so the form and its test say only what
 * applies to a file (hunt 5, F14). "Fill in from a URL" stays: a URL is also how the form moves to another engine
 * (CONN-3).
 */
const fileBased = computed(() => store.driver?.fields.some((field) => field.key === 'file') ?? false);

/** Sign-in and the cloud tunnel beside the fields, or folded under "More" (cloud/rules.ts). */
const signInShown = computed(() =>
  store.draft ? signInUpFront(store.draft.engine, store.draft.host, opened.value.signIn) : false,
);
const tunnelShown = computed(() => opened.value.tunnel);
const tunnelOffered = computed(
  () => usesTls.value && store.draft !== null && tunnelAllowed(store.draft, store.driver),
);
const hasAdvanced = computed(() => store.driver?.fields.some((f) => f.group !== 'main') ?? false);
/** What "More" holds, as its chips name it. */
const moreChips = computed(() => {
  const chip = (key: string): string => t(`connections.form.moreChips.${key}`);
  return [
    ...(usesTls.value ? [chip('tls')] : []),
    ...(hasAdvanced.value ? [chip('options')] : []),
    ...(!signInShown.value && store.draft && signInKinds(store.draft.engine).length > 0
      ? [chip('signIn')]
      : []),
    ...(tunnelOffered.value && !tunnelShown.value ? [chip('tunnel')] : []),
    chip('safeMode'),
    chip('group'),
    chip('colour'),
    chip('startupSql'),
    chip('preConnect'),
  ];
});

/**
 * The validation keys of the fields under "More": the driver's advanced fields, TLS, startup and pre-connect, and
 * sign-in and the tunnel while they fold there.
 */
function folded(key: string): boolean {
  if (key === 'startupSql' || key.startsWith('preConnect.') || key.startsWith('ssl.')) return true;
  if (key === 'auth' || key.startsWith('auth.')) return !signInShown.value;
  if (key === 'tunnel' || key.startsWith('tunnel.')) return !tunnelShown.value;
  const field = store.driver?.fields.find((f) => f.key === key);
  return field !== undefined && field.group !== 'main';
}
// "More" stays open while a field in it shows an error, so the reason Save is disabled is never out of sight.
const moreShown = computed({
  get: () => moreOpen.value || Object.keys(shownErrors.value).some(folded),
  set: (open: boolean) => (moreOpen.value = open),
});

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

/** A URL's port or TLS mode lands under "More", which opens so the user sees what was filled (stores/draft.ts). */
function showFilled(): void {
  if (store.draft && store.driver && fillsMore(store.draft, store.driver)) moreOpen.value = true;
}

async function applyUrl(url: string): Promise<void> {
  urlError.value = null;
  try {
    warnings.value = await importUrl(core, store, bag, url);
    showFilled();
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
  // Database 1.x §7.1: while the command provides the password, the stored one is kept, whatever the field says. B7:
  // while it comes from `.env`, the core reads it there.
  if (store.passwordFromCommand || store.passwordFromEnv) delete secrets.dbPassword;
  return {
    ...plain(sendable(store.draft as NonNullable<typeof store.draft>)),
    ...(original ? { id: original.id, order: original.order } : {}),
    ...(Object.keys(secrets).length > 0 ? { secrets } : {}),
  };
}

/** B7: the password the core reads from the site's `.env`, while the form takes it from there. */
const envPassword = () => (store.passwordFromEnv ? { passwordFrom: store.passwordFromEnv } : {});
const fromEnv = computed(() => ui.form?.fromEnv ?? null);
const refusedFor = (reason: string): boolean =>
  [saveError.value, testError.value].some(
    (error) => (error?.data as { reason?: unknown } | undefined)?.reason === reason,
  );
/** The core says `.env` changed since the form was filled: it can be filled again. */
const envChanged = computed(() => refusedFor('envChanged'));
/** 2.84.0: filled from a connection an agent proposed (composables/proposals.ts). */
const fromProposal = computed(() => ui.form?.fromProposal ?? null);
/** The proposal expired or was dismissed since, and its password with it: the field takes a typed one. */
const proposalGone = computed(() => refusedFor('proposalGone'));
watch(proposalGone, (gone) => {
  if (gone && store.passwordFromEnv?.kind === 'proposal') store.passwordFromEnv = null;
});
const refill = (): void => {
  if (fromEnv.value) void fillFromEnv(ctx, fromEnv.value.source);
};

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
      ...envPassword(),
    });
  } catch (error) {
    cloudStore.refuse(error);
    testError.value = toSuiteError(error);
  } finally {
    testing.value = false;
  }
}

/** The main action: save, then open in this window. */
async function saveAndConnect(): Promise<void> {
  const id = await save(false);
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

/** Saves the form and closes it; with `restore`, the window shows the connection it showed before (stores/ui.ts). */
async function save(restore = true): Promise<string | null> {
  if (!store.draft || !valid.value || saving.value) return null;
  const draft = outgoing();
  // Busy before the confirm: Enter and a click while it is open would otherwise queue a second one, and a second save.
  saving.value = true;
  try {
    if (!(await confirmAskDeletes(draft))) return null;
    saveError.value = null;
    cloudStore.forget();
    const created = !editing.value;
    const config = await core.connections.save({ draft, ...envPassword() });
    bag.reset();
    connections.upsert(config);
    // B7: one made from a site's `.env` joins the site's Project environment; 2.84.0: one an agent proposed, the
    // agent's. Else the window's Project, if any.
    const link = fromEnv.value?.form.link ?? fromProposal.value?.link;
    if (created && link) await linkConnection(core, config, link);
    else if (created) await linkToWindowProject(core, config);
    // Saved with its password, the core ended the proposal; saved with a typed one, it is done too.
    if (fromProposal.value)
      await core.connections.proposals.dismiss({ id: fromProposal.value.proposalId }).catch(() => undefined);
    ctx.toasts.show({ kind: 'success', title: t('connections.form.saved', { name: config.name }) });
    ui.closeForm(restore);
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
  <div
    ref="page"
    tabindex="-1"
    class="page-panel flex flex-col gap-5 self-start pt-7 pb-12 outline-none"
    data-testid="connections.form"
    @keydown.esc="(event: KeyboardEvent) => !event.defaultPrevented && ui.closeForm()"
  >
    <CommonPageHeader :menu-label="t('connections.form.more')">
      <template #lead>
        <CommonIconTile :size="44"><Plus aria-hidden="true" /></CommonIconTile>
      </template>
      <template #breadcrumb>
        <CommonButton
          type="button"
          variant="link"
          class="text-text-2 h-auto p-0 text-xs"
          data-testid="connections.form.cancel"
          @click="ui.closeForm()"
          >{{ back }}</CommonButton
        >
      </template>
      <template #title>
        <span data-testid="connections.form.title">{{
          editing ? (store.original?.name ?? t('connections.form.editTitle')) : t('connections.form.newTitle')
        }}</span>
      </template>
      <template #status>
        <p class="text-text-2 m-0" data-testid="connections.form.description">
          {{ t(fileBased ? 'connections.form.descriptionFile' : 'connections.form.description') }}
          <CommonButton
            type="button"
            variant="link"
            class="h-auto p-0 align-baseline"
            :aria-expanded="urlOpen"
            data-testid="connections.form.importUrl"
            @click="urlOpen = !urlOpen"
            >{{ t('connections.form.importUrl') }}</CommonButton
          >
        </p>
      </template>
    </CommonPageHeader>
    <ErrorBlock v-if="loadError" :error="loadError" />
    <form
      v-else-if="store.draft"
      class="grid gap-5"
      data-testid="connections.form.body"
      @submit.prevent="save()"
      @input="edit"
      @focusout="touch"
    >
      <div v-if="urlOpen" class="grid gap-1">
        <div class="flex gap-1.5">
          <CommonInput
            v-model="urlText"
            size="form"
            class="flex-1"
            :placeholder="t('connections.form.urlPlaceholder')"
            :aria-label="t('connections.form.importUrl')"
            data-testid="connections.form.importUrl.input"
            @keydown.enter.prevent="applyUrl(urlText)"
          />
          <CommonButton
            type="button"
            class="h-auto"
            data-testid="connections.form.importUrl.apply"
            @click="applyUrl(urlText)"
            >{{ t('connections.form.importUrlApply') }}</CommonButton
          >
        </div>
        <p v-if="urlError" class="text-destructive text-xs" data-testid="connections.form.importUrl.error">
          {{ urlError }}
        </p>
      </div>
      <CommonNotice v-if="store.weak" tone="needsYou" data-testid="connections.form.weakSecrets">{{
        t('connections.form.weakSecrets')
      }}</CommonNotice>
      <EnvFillNotice
        v-if="fromEnv"
        :site-name="fromEnv.siteName"
        :notes="fromEnv.form.notes"
        :changed="envChanged"
        @refill="refill"
      />
      <CommonNotice
        v-if="fromProposal"
        :tone="proposalGone ? 'needsYou' : 'info'"
        data-testid="connections.form.fromProposal"
        >{{
          proposalGone
            ? t('connections.proposal.gone')
            : t('connections.proposal.filled', { client: fromProposal.client })
        }}</CommonNotice
      >
      <CommonNotice v-if="warnings.length > 0" data-testid="connections.form.warnings">
        <ul class="m-0 list-none p-0">
          <li v-for="warning in warnings" :key="warning">{{ warning }}</li>
        </ul>
      </CommonNotice>
      <EnginePicker />
      <CommonCard class="gap-5 px-5 py-5">
        <div class="grid grid-cols-12 gap-x-3 gap-y-4">
          <div class="col-span-12 grid content-start gap-1.5 sm:col-span-4">
            <CommonLabel for="connections-form-name"
              >{{ t('connections.form.name')
              }}<span aria-hidden="true"> {{ t('connections.form.requiredMark') }}</span></CommonLabel
            >
            <CommonInput
              id="connections-form-name"
              v-model="store.draft.name"
              size="form"
              :aria-invalid="shownErrors['name'] !== undefined || undefined"
              data-testid="connections.form.name"
            />
            <p
              v-if="shownErrors['name']"
              class="text-destructive text-xs"
              data-testid="connections.form.error.name"
            >
              {{ t(shownErrors['name'] ?? '') }}
            </p>
          </div>
          <DriverFields part="main" :errors="shownErrors" @import-url="applyUrl" />
        </div>
        <SignInSection v-if="signInShown" :errors="shownErrors" />
        <SshSection v-if="usesTls" :errors="shownErrors" />
        <CloudTunnelSection v-if="tunnelOffered && tunnelShown" :errors="shownErrors" />
        <ToolStatus :tools="cloud.tools.value" />
        <EnvironmentField />
        <CommonMoreFold
          v-model:open="moreShown"
          :label="t('connections.form.moreLabel')"
          :chips="moreChips"
          data-testid="connections.form.more"
        >
          <div class="grid gap-6 pt-3">
            <div v-if="hasAdvanced" class="grid grid-cols-12 gap-x-3 gap-y-4">
              <DriverFields part="more" :errors="shownErrors" />
            </div>
            <SignInSection v-if="!signInShown" :errors="shownErrors" />
            <CloudTunnelSection v-if="tunnelOffered && !tunnelShown" :errors="shownErrors" />
            <TlsSection v-if="usesTls" />
            <IdentitySection />
            <StartupSection :errors="shownErrors" />
          </div>
        </CommonMoreFold>
      </CommonCard>
      <ErrorBlock v-if="saveError" :error="saveError" data-testid="connections.form.saveError" />
      <!-- Board NebAdd's footer: the test's outcome and where the password goes on the left, the buttons on the right. -->
      <div class="flex flex-wrap items-start gap-x-6 gap-y-3">
        <div class="grid min-w-0 flex-1 basis-80 gap-2">
          <TestSteps :result="testResult" :error="testError" :file="fileBased" />
          <p
            v-if="!fileBased"
            class="text-text-3 m-0 flex items-center gap-1.5 text-xs"
            data-testid="connections.form.passwordNote"
          >
            <Lock class="size-3.5 shrink-0" aria-hidden="true" />{{ t('connections.form.passwordNote') }}
          </p>
        </div>
        <div class="ms-auto grid justify-items-end gap-2">
          <div class="flex flex-wrap items-center justify-end gap-2.5">
            <CommonButton
              type="button"
              variant="outline"
              :disabled="!valid || testing"
              :disabled-reason="formBlocked"
              data-testid="connections.form.test"
              @click="test"
              ><Zap aria-hidden="true" />{{
                testing ? t('connections.form.testing') : t('connections.form.test')
              }}</CommonButton
            >
            <CommonButton
              type="button"
              variant="outline"
              :disabled="!valid || saving"
              :disabled-reason="formBlocked"
              data-testid="connections.form.save"
              @click="save()"
              >{{ t('connections.form.save') }}</CommonButton
            >
            <CommonButton
              type="button"
              :disabled="!valid || saving"
              :disabled-reason="formBlocked"
              data-testid="connections.form.saveAndConnect"
              @click="saveAndConnect"
              ><Check aria-hidden="true" />{{ t('connections.form.saveAndConnect') }}</CommonButton
            >
          </div>
          <p
            v-if="formBlocked"
            class="text-text-2 m-0 text-right text-xs"
            data-testid="connections.form.disabledReason"
          >
            {{ formBlocked }}
          </p>
        </div>
      </div>
    </form>
  </div>
</template>

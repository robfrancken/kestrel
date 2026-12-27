<script setup lang="ts">
import {
  EnvironmentTagSchema,
  toSuiteError,
  type EnvironmentTag,
  type SecretPolicy,
  type ServerDraft,
  type SshAuthMethod,
  type SshHop,
  type SuiteError,
} from '@suite/contracts';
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
  CommonSegmented,
} from '@suite/ui-kit';
import { Plus } from '@lucide/vue';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import FileInput from '#app/shared/components/FileInput.vue';
import { useShell, useShellInternal } from '#app/shell/use-shell';
import { tagLooser } from '../composables/environments';
import {
  draftOf,
  emptyServer,
  MAX_JUMP_HOSTS,
  serverErrors,
  testServer,
  type TestOutcome,
} from '../composables/servers';
import { useServersStore } from '../stores/servers';
import { useProjectsUiStore } from '../stores/ui';
import JumpHostRow from './JumpHostRow.vue';
import ServerTestOutcome from './ServerTestOutcome.vue';

// Create or edit a Server (suite integration §3.5, §5.4), from Settings → Servers or the overview's Create new….
// A new Server created from an environment is linked to it. Test connects with the saved settings. Moving a saved
// Server to a looser protection level says so, and Save asks first. Settings v2 (board SetServerForm): Sign in
// with as segmented choices, small labels over the sign-in and the jump hosts, and Cancel as
// the secondary button. Environment and Secrets share a row and keep to their content's height, so Environment's hint
// never stretches Secrets' label and select out of line (the UI polish pass of 2026-12-24).
const props = defineProps<{
  serverId: string | null;
  linkTo: { projectId: string; environmentKey: string } | null;
}>();
const ctx = useShell();
const settings = useShellInternal().settings;
const { t } = useI18n();
const servers = useServersStore();
const ui = useProjectsUiStore();
const AUTH: SshAuthMethod[] = ['auto', 'agent', 'key', 'password', 'keyboardInteractive'];
const POLICIES: SecretPolicy[] = ['store', 'ask'];
/** Sign in with, as segmented choices (board SetServerForm v2). */
const authOptions = computed(() =>
  AUTH.map((method) => ({ value: method, label: t(`projects.servers.authMethods.${method}`) })),
);
/** A section label over a group of fields ("Sign in with", "Jump hosts"): sentence case, as the fields' own labels are. */
const SECTION = 'text-sm font-medium';
const TAGS = EnvironmentTagSchema.options;

const existing = props.serverId === null ? undefined : servers.servers.find((s) => s.id === props.serverId);
const draft = shallowRef<ServerDraft>(existing ? draftOf(existing) : emptyServer());
const errors = computed(() => serverErrors(draft.value));
// The polish pass (2026-12-24): a field shows its error once it has been left, or every field after a Save that found
// one; never on open. A jump host counts as left once edited.
const touched = shallowRef<ReadonlySet<string>>(new Set());
const attempted = shallowRef(false);
const touch = (field: string): void => {
  if (!touched.value.has(field)) touched.value = new Set([...touched.value, field]);
};
/** The field an error belongs to: `jumpHosts.0.host` is jump host 0's. */
const fieldOf = (key: string): string =>
  key.startsWith('jumpHosts.') ? key.split('.').slice(0, 2).join('.') : key;
const shown = computed(() =>
  Object.keys(errors.value).filter((key) => attempted.value || touched.value.has(fieldOf(key))),
);
const shows = (field: string): boolean => shown.value.some((key) => fieldOf(key) === field);
const error = shallowRef<SuiteError | null>(null);
/** What runs now; Save and Test wait for it. */
const busy = shallowRef<'saving' | 'testing' | null>(null);
const tested = shallowRef<TestOutcome | null>(null);
const savedId = shallowRef<string | null>(props.serverId);
const looser = computed(
  () =>
    existing !== undefined &&
    tagLooser(settings.settings['safety.ladder'], existing.environment, draft.value.environment),
);

const set = <K extends keyof ServerDraft>(key: K, value: ServerDraft[K]): void => {
  draft.value = { ...draft.value, [key]: value };
};
const text = (value: string | number): string => String(value);

function setHop(index: number, hop: SshHop): void {
  touch(`jumpHosts.${index}`);
  set(
    'jumpHosts',
    draft.value.jumpHosts.map((h, i) => (i === index ? hop : h)),
  );
}
function moveHop(index: number, delta: -1 | 1): void {
  const hops = [...draft.value.jumpHosts];
  const [hop] = hops.splice(index, 1);
  if (hop) hops.splice(index + delta, 0, hop);
  set('jumpHosts', hops);
}
function addHop(): void {
  set('jumpHosts', [
    ...draft.value.jumpHosts,
    { alias: null, host: null, port: null, user: null, auth: 'auto', keyFile: null },
  ]);
}

const close = (): void => {
  ui.serverForm = null;
};

async function save(): Promise<void> {
  if (busy.value !== null) return;
  if (Object.keys(errors.value).length > 0) {
    attempted.value = true;
    return;
  }
  // Busy before the confirm, so a double press asks, and saves, once.
  busy.value = 'saving';
  error.value = null;
  try {
    if (
      looser.value &&
      !(await ctx.dialogs.confirm({
        title: t('projects.looser.title'),
        message: t('projects.looser.server', { name: draft.value.name }),
        confirmLabel: t('projects.looser.confirm'),
      }))
    )
      return;
    const clean = draft.value;
    if (savedId.value === null) {
      const created = await ctx.core.servers.create({ draft: clean });
      savedId.value = created.id;
      if (props.linkTo)
        await ctx.core.projects.link({
          ...props.linkTo,
          applet: 'shared',
          kind: 'server',
          targetId: created.id,
        });
    } else await ctx.core.servers.update({ id: savedId.value, draft: clean });
    await servers.refresh(ctx.core);
    close();
  } catch (cause) {
    error.value = toSuiteError(cause);
  } finally {
    busy.value = null;
  }
}

async function test(): Promise<void> {
  if (savedId.value === null || busy.value !== null) return;
  tested.value = null;
  busy.value = 'testing';
  tested.value = await testServer(ctx, savedId.value);
  busy.value = null;
}

// UI clarity, pass 2: why a button is off, the first reason that applies; null while it's on.
const busyReason = (): string | null =>
  busy.value === null ? null : t(`projects.servers.form.${busy.value}`);
/** Why Save does nothing yet: busy, or a field with its error showing. */
const saveBlocked = computed(
  (): string | null => busyReason() ?? (shown.value.length > 0 ? t('projects.servers.form.fixFields') : null),
);
const addJumpBlocked = computed((): string | null =>
  draft.value.jumpHosts.length >= MAX_JUMP_HOSTS
    ? t('projects.servers.form.jumpLimit', { max: MAX_JUMP_HOSTS })
    : null,
);
</script>

<template>
  <CommonDialog :open="true" @update:open="(open: boolean) => !open && close()">
    <CommonDialogContent class="max-h-[85vh] overflow-auto sm:max-w-xl" data-testid="projects.servers.form">
      <CommonDialogHeader class="flex-row items-center gap-3 text-left">
        <div class="grid gap-0.5">
          <CommonDialogTitle>{{
            serverId === null ? t('projects.servers.form.newTitle') : t('projects.servers.form.editTitle')
          }}</CommonDialogTitle>
          <CommonDialogDescription>{{ t('projects.servers.form.description') }}</CommonDialogDescription>
        </div>
      </CommonDialogHeader>
      <form class="grid gap-3" @submit.prevent="save">
        <div class="grid grid-cols-2 gap-2">
          <div class="col-span-2 grid gap-1">
            <CommonLabel for="projects-server-name">{{ t('projects.servers.form.name') }}</CommonLabel>
            <CommonInput
              id="projects-server-name"
              size="form"
              :model-value="draft.name"
              :aria-invalid="shows('name') || undefined"
              data-testid="projects.servers.form.name"
              @blur="touch('name')"
              @update:model-value="(v) => set('name', text(v))"
            />
          </div>
          <div class="grid gap-1">
            <CommonLabel for="projects-server-host">{{ t('projects.servers.form.host') }}</CommonLabel>
            <CommonInput
              id="projects-server-host"
              size="form"
              :model-value="draft.host"
              :aria-invalid="shows('host') || undefined"
              data-testid="projects.servers.form.host"
              @blur="touch('host')"
              @update:model-value="(v) => set('host', text(v).trim())"
            />
          </div>
          <div class="grid gap-1">
            <CommonLabel for="projects-server-port">{{ t('projects.servers.form.port') }}</CommonLabel>
            <CommonInput
              id="projects-server-port"
              size="form"
              type="number"
              :model-value="String(draft.port)"
              :aria-invalid="shows('port') || undefined"
              data-testid="projects.servers.form.port"
              @blur="touch('port')"
              @update:model-value="(v) => set('port', Number(v))"
            />
          </div>
          <div class="grid gap-1">
            <CommonLabel for="projects-server-user">{{ t('projects.servers.form.user') }}</CommonLabel>
            <CommonInput
              id="projects-server-user"
              size="form"
              :model-value="draft.user"
              data-testid="projects.servers.form.user"
              @update:model-value="(v) => set('user', text(v).trim())"
            />
          </div>
          <div class="col-span-2 grid gap-1">
            <span id="projects-server-auth-label" :class="SECTION">{{
              t('projects.servers.form.auth')
            }}</span>
            <CommonSegmented
              id="projects-server-auth"
              aria-labelledby="projects-server-auth-label"
              :model-value="draft.auth"
              :options="authOptions"
              class="max-w-full flex-wrap"
              data-testid="projects.servers.form.auth"
              @update:model-value="(value) => set('auth', value as SshAuthMethod)"
            />
          </div>
          <div v-if="draft.auth === 'auto' || draft.auth === 'key'" class="col-span-2 grid gap-1">
            <CommonLabel for="projects-server-key">{{ t('projects.servers.form.keyPath') }}</CommonLabel>
            <FileInput
              id="projects-server-key"
              size="form"
              test-id="projects.servers.form.keyPath"
              grant="key"
              :model-value="draft.keyPath"
              @update:model-value="(v) => set('keyPath', v?.trim() || null)"
            />
          </div>
          <div class="grid content-start gap-1">
            <CommonLabel for="projects-server-environment">{{
              t('projects.servers.form.environment')
            }}</CommonLabel>
            <CommonNativeSelect
              id="projects-server-environment"
              size="form"
              :model-value="draft.environment"
              class="w-full"
              data-testid="projects.servers.form.environment"
              @change="
                (e: Event) => set('environment', (e.target as HTMLSelectElement).value as EnvironmentTag)
              "
            >
              <CommonNativeSelectOption v-for="tag in TAGS" :key="tag" :value="tag">{{
                t(`shell.environment.${tag}`)
              }}</CommonNativeSelectOption>
            </CommonNativeSelect>
            <p class="text-text-2 text-xs">{{ t('projects.servers.form.environmentHint') }}</p>
            <p v-if="looser" class="text-warning text-xs" data-testid="projects.servers.form.looser">
              {{ t('projects.looser.warning') }}
            </p>
          </div>
          <div class="grid content-start gap-1">
            <CommonLabel for="projects-server-policy">{{
              t('projects.servers.form.secretPolicy')
            }}</CommonLabel>
            <CommonNativeSelect
              id="projects-server-policy"
              size="form"
              :model-value="draft.secretPolicy"
              class="w-full"
              data-testid="projects.servers.form.secretPolicy"
              @change="
                (e: Event) => set('secretPolicy', (e.target as HTMLSelectElement).value as SecretPolicy)
              "
            >
              <CommonNativeSelectOption v-for="policy in POLICIES" :key="policy" :value="policy">{{
                t(`projects.servers.policy.${policy}`)
              }}</CommonNativeSelectOption>
            </CommonNativeSelect>
          </div>
        </div>
        <span v-if="draft.jumpHosts.length > 0" :class="SECTION">{{
          t('projects.servers.form.jumpHosts')
        }}</span>
        <JumpHostRow
          v-for="(hop, index) in draft.jumpHosts"
          :key="index"
          :hop="hop"
          :index="index"
          :count="draft.jumpHosts.length"
          :invalid="shows(`jumpHosts.${index}`)"
          @update="(next) => setHop(index, next)"
          @move="(delta) => moveHop(index, delta)"
          @remove="
            set(
              'jumpHosts',
              draft.jumpHosts.filter((_, i) => i !== index),
            )
          "
        />
        <CommonButton
          type="button"
          variant="outline"
          size="sm"
          class="justify-self-start"
          :disabled-reason="addJumpBlocked"
          data-testid="projects.servers.form.addJump"
          @click="addHop"
        >
          <Plus class="size-3.5" />{{ t('projects.servers.form.addJump') }}
        </CommonButton>
        <p
          v-if="addJumpBlocked"
          class="text-text-2 text-xs"
          data-testid="projects.servers.form.addJumpBlocked"
        >
          {{ addJumpBlocked }}
        </p>
        <ServerTestOutcome :outcome="tested" testid="projects.servers.form.testOk" />
        <ErrorBlock v-if="error" :error="error" :title="t('projects.error.saveServer')" />
      </form>
      <CommonDialogFooter class="items-center">
        <p
          v-if="saveBlocked"
          class="text-text-2 me-auto text-xs"
          data-testid="projects.servers.form.saveBlocked"
        >
          {{ saveBlocked }}
        </p>
        <CommonButton
          v-if="savedId !== null"
          variant="outline"
          class="mr-auto"
          :disabled-reason="busyReason()"
          data-testid="projects.servers.form.test"
          @click="test"
          >{{ t('projects.servers.test') }}</CommonButton
        >
        <CommonButton variant="secondary" data-testid="projects.servers.form.cancel" @click="close">{{
          t('projects.action.cancel')
        }}</CommonButton>
        <CommonButton
          :disabled-reason="busyReason()"
          data-testid="projects.servers.form.save"
          @click="save"
          >{{ t('projects.action.save') }}</CommonButton
        >
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>

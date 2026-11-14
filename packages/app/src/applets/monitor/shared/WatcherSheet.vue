<script setup lang="ts">
import {
  MONITOR_WEBHOOK_FORMATS,
  toSuiteError,
  type MonitorChangePlan,
  type MonitorChannel,
  type MonitorWatcher,
  type MonitorWebhookFormat,
  type SuiteError,
} from '@suite/contracts';
import {
  CommonBadge,
  CommonButton,
  CommonCheckbox,
  CommonInput,
  CommonNotice,
  CommonSegmented,
  CommonSheet,
  CommonSheetContent,
  CommonSheetDescription,
  CommonSheetHeader,
  CommonSheetTitle,
  CommonSwitch,
  type CommonStatusTone,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { errorText } from '#app/shared/error-text';
import { useNow } from '#app/shell/components/home/age';
import { useShell } from '#app/shell/use-shell';
import { ago } from './look';
import PlanDialog from './PlanDialog.vue';

// A server's watcher and its alert channels (monitor applet design §4.10, §5.4; MON-35 to MON-37). The watcher keeps
// checking while {brand} is closed: it is installed, updated or removed as a plan behind the confirm gate, and runs as
// the monitor login, which {applet.deploy} sets up. Its channels, a webhook and e-mail, are write-only: an address
// goes to the core once (monitor.channels.*), which keeps it encrypted and never sends it back, so this sheet shows
// only that one is set, and for the webhook its host and format. The field is emptied once saved or left.
const props = defineProps<{ serverId: string; serverName: string }>();
const open = defineModel<boolean>('open', { required: true });
const { t } = useI18n();
const ctx = useShell();
const now = useNow();
const tr = (key: string, params?: Record<string, unknown>, plural?: number): string =>
  ctx.i18n.t(key, params, plural);

const watcher = shallowRef<MonitorWatcher | null>(null);
const failure = shallowRef<SuiteError | null>(null);
/** Which channels the next plan turns on; each only once its address is set. */
const on = shallowRef<Record<MonitorChannel, boolean>>({ webhook: false, email: false });

async function load(): Promise<void> {
  try {
    const read = await ctx.core.monitor.watcher.get({ serverId: props.serverId });
    watcher.value = read;
    failure.value = null;
    on.value = {
      webhook: read.channels.webhook.set && (read.config ? read.config.channels.webhook !== null : true),
      email: read.channels.email.set && (read.config ? read.config.channels.email : read.sendmail === true),
    };
  } catch (error) {
    failure.value = toSuiteError(error);
  }
}

// ── The channels: write-only ─────────────────────────────────────────────────────────────────────────────────────
const editing = shallowRef<MonitorChannel | null>(null);
const url = shallowRef('');
const format = shallowRef<MonitorWebhookFormat>('json');
const onMyNetwork = shallowRef(false);
const address = shallowRef('');
const formError = shallowRef<SuiteError | null>(null);
const saving = shallowRef(false);

function edit(channel: MonitorChannel | null): void {
  [editing.value, url.value, address.value, onMyNetwork.value, formError.value] = [
    channel,
    '',
    '',
    false,
    null,
  ];
  format.value = watcher.value?.channels.webhook.format ?? 'json';
}
async function save(channel: MonitorChannel): Promise<void> {
  if (saving.value) return;
  saving.value = true;
  formError.value = null;
  try {
    if (channel === 'webhook')
      await ctx.core.monitor.channels.setWebhook({
        serverId: props.serverId,
        secret: url.value.trim(),
        format: format.value,
        onMyNetwork: onMyNetwork.value,
      });
    else await ctx.core.monitor.channels.setEmail({ serverId: props.serverId, secret: address.value.trim() });
    edit(null);
    await load();
    on.value = { ...on.value, [channel]: true };
  } catch (error) {
    formError.value = toSuiteError(error);
  } finally {
    saving.value = false;
  }
}
async function clear(channel: MonitorChannel): Promise<void> {
  await ctx.core.monitor.channels.clear({ serverId: props.serverId, channel });
  await load();
}

watch(
  open,
  (isOpen) => {
    edit(null);
    if (isOpen) void load();
  },
  { immediate: true },
);

// ── The watcher: a plan behind the confirm gate ──────────────────────────────────────────────────────────────────
const planning = shallowRef<'apply' | 'remove' | null>(null);
const planOpen = computed({
  get: () => planning.value !== null,
  set: (value: boolean) => {
    if (!value) planning.value = null;
  },
});
const make = (): Promise<MonitorChangePlan> =>
  planning.value === 'remove'
    ? ctx.core.monitor.watcher.remove({ serverId: props.serverId })
    : ctx.core.monitor.watcher.plan({ serverId: props.serverId, channels: { ...on.value } });
const apply = (plan: MonitorChangePlan) =>
  ctx.core.monitor.watcher.apply({ planId: plan.planId, hash: plan.hash });

const DRIFT: Record<string, CommonStatusTone> = {
  none: 'success',
  handEdited: 'warning',
  outOfDate: 'warning',
  missing: 'danger',
  foreign: 'warning',
};
const state = computed((): string => {
  const w = watcher.value;
  if (!w?.installed) return t('monitor.watcher.notInstalled');
  return w.lastRunAt
    ? t('monitor.watcher.lastRan', { ago: ago(w.lastRunAt, now.value, tr) })
    : t('monitor.watcher.notRunYet');
});
const webhookLine = computed((): string => {
  const hook = watcher.value?.channels.webhook;
  if (!hook?.set) return t('monitor.watcher.notSet');
  const parts = [t('monitor.watcher.set')];
  if (hook.host) parts.push(hook.host);
  if (hook.format) parts.push(t(`monitor.watcher.format.${hook.format}`));
  return parts.join(' · ');
});
const emailOff = computed((): string | null => {
  const sendmail = watcher.value?.sendmail;
  if (sendmail === false) return t('monitor.watcher.noSendmail');
  if (sendmail === null) return t('monitor.watcher.sendmailUnknown');
  return null;
});
const formats = computed(() =>
  MONITOR_WEBHOOK_FORMATS.map((value) => ({ value, label: t(`monitor.watcher.format.${value}`) })),
);
const setUpAccess = (): void => {
  open.value = false;
  void ctx.commands
    .execute('deploy.openServer', { payload: { serverId: props.serverId, fix: 'monitorAccess' } })
    .catch(() => undefined);
};
</script>

<template>
  <CommonSheet v-model:open="open">
    <CommonSheetContent side="right" class="overflow-y-auto sm:max-w-lg" data-testid="monitor.watcher.sheet">
      <CommonSheetHeader>
        <CommonSheetTitle>{{ t('monitor.watcher.title', { server: serverName }) }}</CommonSheetTitle>
        <CommonSheetDescription>{{ t('monitor.watcher.description') }}</CommonSheetDescription>
      </CommonSheetHeader>

      <div class="flex flex-col gap-5 px-4 pb-6">
        <CommonNotice v-if="failure" tone="danger" data-testid="monitor.watcher.loadFailed">{{
          errorText(failure, ctx.i18n)
        }}</CommonNotice>

        <template v-if="watcher">
          <section class="flex flex-wrap items-center gap-2 text-sm" data-testid="monitor.watcher.state">
            <span class="text-text">{{ state }}</span>
            <CommonBadge v-if="watcher.drift" :tone="DRIFT[watcher.drift] ?? 'neutral'">{{
              t(`monitor.watcher.drift.${watcher.drift}`)
            }}</CommonBadge>
          </section>

          <CommonNotice v-if="!watcher.access" tone="info" data-testid="monitor.watcher.needsAccess">
            {{ t('monitor.watcher.needsAccess') }}
            <template #action>
              <CommonButton
                variant="secondary"
                size="sm"
                data-testid="monitor.watcher.setUpAccess"
                @click="setUpAccess"
                >{{ t('monitor.watcher.setUpAccess') }}</CommonButton
              >
            </template>
          </CommonNotice>

          <section class="flex flex-col gap-3">
            <h3 class="text-text m-0 text-sm font-semibold">{{ t('monitor.watcher.channels') }}</h3>
            <p class="text-text-3 m-0 text-xs">{{ t('monitor.watcher.writeOnly') }}</p>

            <!-- The webhook: set or not, its host and its format; never the address. -->
            <div
              class="border-line-faint flex flex-col gap-2 border-t pt-3"
              data-testid="monitor.watcher.webhook"
            >
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="flex flex-col">
                  <span class="text-text text-sm font-medium">{{ t('monitor.watcher.webhook') }}</span>
                  <span class="text-text-2 text-xs" data-testid="monitor.watcher.webhook.state">{{
                    webhookLine
                  }}</span>
                </span>
                <span class="flex items-center gap-2">
                  <CommonSwitch
                    :model-value="on.webhook"
                    :disabled="!watcher.channels.webhook.set"
                    :aria-label="t('monitor.watcher.sendBy.webhook')"
                    data-testid="monitor.watcher.webhook.on"
                    @update:model-value="(value: boolean) => (on = { ...on, webhook: value })"
                  />
                </span>
              </div>
              <form
                v-if="editing === 'webhook'"
                class="flex flex-col gap-2"
                data-testid="monitor.watcher.webhook.form"
                @submit.prevent="save('webhook')"
              >
                <CommonInput
                  v-model="url"
                  type="url"
                  autocomplete="off"
                  spellcheck="false"
                  :aria-label="t('monitor.watcher.webhookUrl')"
                  :placeholder="t('monitor.watcher.webhookPlaceholder')"
                  data-testid="monitor.watcher.webhook.url"
                />
                <CommonSegmented
                  :model-value="format"
                  :options="formats"
                  class="self-start"
                  :aria-label="t('monitor.watcher.formatLabel')"
                  data-testid="monitor.watcher.webhook.format"
                  @update:model-value="(value: string) => (format = value as MonitorWebhookFormat)"
                />
                <label class="text-text-2 flex cursor-pointer items-center gap-2 text-xs">
                  <CommonCheckbox
                    :model-value="onMyNetwork"
                    data-testid="monitor.watcher.webhook.onMyNetwork"
                    @update:model-value="
                      (checked: boolean | 'indeterminate') => (onMyNetwork = checked === true)
                    "
                  />{{ t('monitor.watcher.onMyNetwork') }}
                </label>
                <p
                  v-if="formError"
                  role="alert"
                  class="text-danger m-0 text-xs"
                  data-testid="monitor.watcher.webhook.error"
                >
                  {{ errorText(formError, ctx.i18n) }}
                </p>
                <span class="flex gap-2">
                  <CommonButton
                    type="submit"
                    size="sm"
                    :disabled="url.trim() === '' || saving"
                    data-testid="monitor.watcher.webhook.save"
                    >{{ t('monitor.watcher.save') }}</CommonButton
                  >
                  <CommonButton
                    variant="secondary"
                    size="sm"
                    data-testid="monitor.watcher.webhook.cancel"
                    @click="edit(null)"
                    >{{ t('monitor.watcher.cancel') }}</CommonButton
                  >
                </span>
              </form>
              <span v-else class="flex gap-2">
                <CommonButton
                  variant="secondary"
                  size="sm"
                  data-testid="monitor.watcher.webhook.edit"
                  @click="edit('webhook')"
                  >{{
                    t(watcher.channels.webhook.set ? 'monitor.watcher.replace' : 'monitor.watcher.setWebhook')
                  }}</CommonButton
                >
                <CommonButton
                  v-if="watcher.channels.webhook.set"
                  variant="ghost"
                  size="sm"
                  data-testid="monitor.watcher.webhook.clear"
                  @click="clear('webhook')"
                  >{{ t('monitor.watcher.clear') }}</CommonButton
                >
              </span>
            </div>

            <!-- E-mail through the server's own sendmail: set or not; never the address. -->
            <div
              class="border-line-faint flex flex-col gap-2 border-t pt-3"
              data-testid="monitor.watcher.email"
            >
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="flex flex-col">
                  <span class="text-text text-sm font-medium">{{ t('monitor.watcher.email') }}</span>
                  <span class="text-text-2 text-xs" data-testid="monitor.watcher.email.state">{{
                    emailOff ??
                    t(watcher.channels.email.set ? 'monitor.watcher.set' : 'monitor.watcher.notSet')
                  }}</span>
                </span>
                <CommonSwitch
                  :model-value="on.email"
                  :disabled="!watcher.channels.email.set || emailOff !== null"
                  :aria-label="t('monitor.watcher.sendBy.email')"
                  data-testid="monitor.watcher.email.on"
                  @update:model-value="(value: boolean) => (on = { ...on, email: value })"
                />
              </div>
              <form
                v-if="editing === 'email'"
                class="flex flex-col gap-2"
                data-testid="monitor.watcher.email.form"
                @submit.prevent="save('email')"
              >
                <CommonInput
                  v-model="address"
                  type="email"
                  autocomplete="off"
                  :aria-label="t('monitor.watcher.emailAddress')"
                  data-testid="monitor.watcher.email.address"
                />
                <p
                  v-if="formError"
                  role="alert"
                  class="text-danger m-0 text-xs"
                  data-testid="monitor.watcher.email.error"
                >
                  {{ errorText(formError, ctx.i18n) }}
                </p>
                <span class="flex gap-2">
                  <CommonButton
                    type="submit"
                    size="sm"
                    :disabled="address.trim() === '' || saving"
                    data-testid="monitor.watcher.email.save"
                    >{{ t('monitor.watcher.save') }}</CommonButton
                  >
                  <CommonButton
                    variant="secondary"
                    size="sm"
                    data-testid="monitor.watcher.email.cancel"
                    @click="edit(null)"
                    >{{ t('monitor.watcher.cancel') }}</CommonButton
                  >
                </span>
              </form>
              <span v-else-if="emailOff === null" class="flex gap-2">
                <CommonButton
                  variant="secondary"
                  size="sm"
                  data-testid="monitor.watcher.email.edit"
                  @click="edit('email')"
                  >{{
                    t(watcher.channels.email.set ? 'monitor.watcher.replace' : 'monitor.watcher.setEmail')
                  }}</CommonButton
                >
                <CommonButton
                  v-if="watcher.channels.email.set"
                  variant="ghost"
                  size="sm"
                  data-testid="monitor.watcher.email.clear"
                  @click="clear('email')"
                  >{{ t('monitor.watcher.clear') }}</CommonButton
                >
              </span>
            </div>
          </section>

          <section class="border-line-faint flex flex-wrap gap-2 border-t pt-4">
            <CommonButton
              :disabled="!watcher.access"
              :data-testid="watcher.installed ? 'monitor.watcher.update' : 'monitor.watcher.install'"
              @click="planning = 'apply'"
              >{{ t(watcher.installed ? 'monitor.watcher.update' : 'monitor.watcher.install') }}</CommonButton
            >
            <CommonButton
              v-if="watcher.installed"
              variant="secondary"
              data-testid="monitor.watcher.remove"
              @click="planning = 'remove'"
              >{{ t('monitor.watcher.remove') }}</CommonButton
            >
          </section>
        </template>
      </div>
    </CommonSheetContent>
  </CommonSheet>
  <PlanDialog
    v-model:open="planOpen"
    area="watcher"
    :server-id="serverId"
    :server-name="serverName"
    :make="make"
    :apply="apply"
    @started="load"
  />
</template>

<script setup lang="ts">
import { Copy, ExternalLink } from '@lucide/vue';
import {
  toSuiteError,
  type MonitorServerDetail,
  type MonitorVulnDetail,
  type SuiteError,
} from '@suite/contracts';
import {
  CommonBadge,
  CommonButton,
  CommonCheckbox,
  CommonChip,
  CommonInput,
  CommonNotice,
  CommonTextarea,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { vulnTone } from '#app/applets/monitor/shared/look';
import { errorText } from '#app/shared/error-text';
import { useShell } from '#app/shell/use-shell';
import { distroOf, routeOf, updateCommand, whereOf } from '../composables/vulns';

// A vulnerability finding's page (monitor applet design §4.6, §5.3; MON-22, MON-24): OSV's summary and details, both
// ratings when the distro's and CVSS differ, the installed and fixed versions, where it is installed, how the fix
// arrives with its action (See updates and Copy command on a server, Deploy… when the Project already has the fix, the
// update command for a dependency), the references, and Ignore… with a reason, an end date and, with a Project, "for
// the team". Everything from OSV is plain text, and a reference opens only as https in the system browser.
const props = defineProps<{ findingId: string; server: MonitorServerDetail | null }>();
const emit = defineEmits<{ changed: [] }>();
const { t } = useI18n();
const ctx = useShell();

const finding = shallowRef<MonitorVulnDetail | null>(null);
const failure = shallowRef<SuiteError | null>(null);
const ignoring = shallowRef(false);
const reason = shallowRef('');
const until = shallowRef('');
const team = shallowRef(false);
const ignoreError = shallowRef<SuiteError | null>(null);

async function load(): Promise<void> {
  const id = props.findingId;
  try {
    const found = await ctx.core.monitor.vulns.get({ findingId: id });
    if (props.findingId === id) [finding.value, failure.value] = [found, null];
  } catch (error) {
    if (props.findingId === id) [finding.value, failure.value] = [null, toSuiteError(error)];
  }
}
watch(
  () => props.findingId,
  () => {
    [ignoring.value, reason.value, until.value, team.value, ignoreError.value] = [false, '', '', false, null];
    void load();
  },
  { immediate: true },
);

const DATE = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const date = (iso: string): string => DATE.format(new Date(iso));

/** The Project an ignore for the team goes in, and the environment Deploy… opens: the finding's, or the server's. */
const link = computed((): { projectId: string; environmentKey: string | null } | null => {
  const location = finding.value?.location;
  if (location?.kind === 'project') return { projectId: location.projectId, environmentKey: null };
  const first = props.server?.links[0];
  return first ? { projectId: first.projectId, environmentKey: first.environmentKey } : null;
});
const rating = computed((): string => {
  const f = finding.value;
  if (!f || f.scoreSource === null) return t('monitor.vulns.rating.none');
  const severity = t(`monitor.severity.${f.severity}`);
  const score = f.score === null ? '' : f.score.toFixed(1);
  if (f.scoreSource === 'distro')
    return score === ''
      ? t('monitor.vulns.rating.distro', { distro: distroOf(f.package.ecosystem), severity })
      : t('monitor.vulns.rating.distroAndScore', { distro: distroOf(f.package.ecosystem), severity, score });
  return t(`monitor.vulns.rating.${f.scoreSource}`, { severity, score });
});
const where = computed(() => (finding.value ? whereOf(finding.value.location) : null));
const route = computed(() => (finding.value ? routeOf(finding.value) : 'none'));
const command = computed(() => (finding.value ? updateCommand(finding.value) : null));
const references = computed(() =>
  (finding.value?.references ?? []).filter((url) => url.startsWith('https://')),
);

/** Why it is ignored, until when and for whom: the reason is the user's own text. */
const ignoredLine = computed((): string => {
  const ignore = finding.value?.ignore;
  if (!ignore) return '';
  const parts = [t('monitor.vulns.ignore.shown', { reason: ignore.reason })];
  if (ignore.until) parts.push(t('monitor.vulns.ignore.untilDate', { date: date(ignore.until) }));
  if (ignore.team) parts.push(t('monitor.vulns.ignore.forTeam'));
  return parts.join(' · ');
});
const seeUpdates = (): void =>
  void ctx.commands
    .execute('monitor.openServer', { payload: { serverId: props.server!.serverId, tab: 'updates' } })
    .catch(() => undefined);
const deploy = (): void =>
  void ctx.commands
    .execute('deploy.deploy', {
      projectId: link.value?.projectId,
      environmentKey: link.value?.environmentKey ?? undefined,
      payload: {},
    })
    .catch(() => undefined);
const openReference = (url: string): void => void ctx.platform.openExternal(url).catch(() => undefined);

async function copy(text: string): Promise<void> {
  await ctx.platform.clipboard.writeText(text);
  ctx.toasts.show({ kind: 'success', title: t('monitor.vulns.copied') });
}
/** On a server, the line its Updates tab offers: the security updates that install the fix. */
async function copyUpdates(): Promise<void> {
  if (!props.server) return;
  const updates = await ctx.core.monitor.updates.get({ serverId: props.server.serverId }).catch(() => null);
  if (updates?.copyCommand) await copy(updates.copyCommand);
}

async function ignore(): Promise<void> {
  const f = finding.value;
  if (!f || reason.value.trim() === '') return;
  try {
    await ctx.core.monitor.vulns.ignore({
      findingId: f.findingId,
      reason: reason.value.trim(),
      ...(until.value === '' ? {} : { until: new Date(`${until.value}T23:59:59`).toISOString() }),
      team: team.value && link.value !== null,
    });
    ignoring.value = false;
    await load();
    emit('changed');
  } catch (error) {
    ignoreError.value = toSuiteError(error);
  }
}
async function unignore(): Promise<void> {
  const f = finding.value;
  if (!f) return;
  await ctx.core.monitor.vulns.unignore({ findingId: f.findingId });
  await load();
  emit('changed');
}
</script>

<template>
  <CommonNotice v-if="failure" tone="danger" data-testid="monitor.vulns.detail.failed">{{
    t('monitor.vulns.loadFailed', { reason: errorText(failure, ctx.i18n) })
  }}</CommonNotice>
  <div v-else-if="finding" class="flex flex-col gap-5" data-testid="monitor.vulns.detail">
    <div class="flex flex-col gap-2">
      <div class="flex flex-wrap items-center gap-2">
        <CommonBadge :tone="vulnTone(finding.severity)">{{
          t(`monitor.severity.${finding.severity}`)
        }}</CommonBadge>
        <span class="text-text-2 text-sm" data-testid="monitor.vulns.rating">{{ rating }}</span>
      </div>
      <p class="text-text m-0 text-sm" translate="no" data-testid="monitor.vulns.summary">
        {{ finding.summary }}
      </p>
    </div>

    <dl class="m-0 grid grid-cols-[auto_1fr] items-center gap-x-6 gap-y-2.5 text-sm">
      <dt class="text-text-2">{{ t('monitor.vulns.package') }}</dt>
      <dd class="m-0 flex flex-wrap items-center gap-1.5">
        <span class="text-text font-mono" translate="no">{{ finding.package.name }}</span>
        <CommonChip translate="no">{{ finding.package.ecosystem }}</CommonChip>
      </dd>
      <dt class="text-text-2">{{ t('monitor.vulns.installed') }}</dt>
      <dd class="m-0">
        <CommonChip mono translate="no">{{ finding.package.version }}</CommonChip>
      </dd>
      <dt class="text-text-2">{{ t('monitor.vulns.fixedIn') }}</dt>
      <dd class="m-0">
        <CommonChip v-if="finding.fixedVersion" mono translate="no">{{ finding.fixedVersion }}</CommonChip>
        <span v-else class="text-text-2">{{ t('monitor.vulns.noFixedVersion') }}</span>
      </dd>
      <dt class="text-text-2">{{ t('monitor.vulns.where') }}</dt>
      <dd class="m-0 flex flex-wrap items-center gap-1.5" data-testid="monitor.vulns.location">
        <span v-if="where?.key === 'os'">{{ t('monitor.vulns.whereOs') }}</span>
        <template v-else-if="where">
          <span v-if="where.app" translate="no">{{ where.app }}</span>
          <CommonChip mono translate="no">{{ where.file }}</CommonChip>
          <CommonChip v-if="where.dev">{{ t('monitor.vulns.dev') }}</CommonChip>
        </template>
      </dd>
      <template v-if="finding.aliases.length > 0">
        <dt class="text-text-2">{{ t('monitor.vulns.aliases') }}</dt>
        <dd class="m-0 flex flex-wrap gap-1.5">
          <CommonChip v-for="id in finding.aliases" :key="id" mono translate="no">{{ id }}</CommonChip>
        </dd>
      </template>
      <dt class="text-text-2">{{ t('monitor.vulns.firstSeen') }}</dt>
      <dd class="m-0">{{ date(finding.firstSeenAt) }}</dd>
    </dl>

    <section class="flex flex-col gap-2" data-testid="monitor.vulns.route">
      <p class="text-text m-0 text-sm">
        {{ t(`monitor.vulns.route.${route}`, { version: finding.fixedVersion ?? '' }) }}
      </p>
      <div class="flex flex-wrap gap-2">
        <template v-if="route === 'applyUpdates' && server">
          <CommonButton variant="secondary" size="sm" data-testid="monitor.vulns.apply" @click="seeUpdates">{{
            t('monitor.vulns.seeUpdates')
          }}</CommonButton>
          <CommonButton variant="secondary" size="sm" data-testid="monitor.vulns.copy" @click="copyUpdates"
            ><Copy aria-hidden="true" />{{ t('monitor.vulns.copyCommand') }}</CommonButton
          >
        </template>
        <CommonButton
          v-else-if="route === 'deploy' && link"
          variant="secondary"
          size="sm"
          data-testid="monitor.vulns.deploy"
          @click="deploy"
          >{{ t('monitor.vulns.deploy') }}</CommonButton
        >
        <div v-else-if="route === 'update' && command" class="flex min-w-0 flex-1 items-center gap-2">
          <code
            class="bg-neutral-soft text-text min-w-0 flex-1 truncate rounded-[8px] px-2.5 py-1.5 font-mono text-xs"
            translate="no"
            data-testid="monitor.vulns.command"
            >{{ command }}</code
          >
          <CommonButton variant="secondary" size="sm" data-testid="monitor.vulns.copy" @click="copy(command)"
            ><Copy aria-hidden="true" />{{ t('monitor.vulns.copyCommand') }}</CommonButton
          >
        </div>
      </div>
    </section>

    <section v-if="finding.details" class="flex flex-col gap-1.5">
      <h3 class="text-text m-0 text-sm font-semibold">{{ t('monitor.vulns.details') }}</h3>
      <p
        class="text-text-2 m-0 max-h-60 overflow-auto text-sm break-words whitespace-pre-wrap"
        translate="no"
        data-testid="monitor.vulns.details"
      >
        {{ finding.details }}
      </p>
    </section>

    <section v-if="references.length > 0" class="flex flex-col gap-1.5">
      <h3 class="text-text m-0 text-sm font-semibold">{{ t('monitor.vulns.references') }}</h3>
      <ul role="list" class="m-0 flex list-none flex-col gap-1 p-0">
        <li v-for="(url, n) in references" :key="url">
          <CommonButton
            variant="link"
            size="sm"
            class="h-auto max-w-full justify-start px-0 font-mono text-xs"
            :data-testid="`monitor.vulns.reference.${n}`"
            @click="openReference(url)"
            ><span class="truncate" translate="no">{{ url }}</span
            ><ExternalLink aria-hidden="true"
          /></CommonButton>
        </li>
      </ul>
    </section>

    <section class="border-line-faint flex flex-col gap-3 border-t pt-4">
      <template v-if="finding.ignore">
        <p class="text-text-2 m-0 text-sm" data-testid="monitor.vulns.ignored.reason">{{ ignoredLine }}</p>
        <CommonButton
          variant="secondary"
          size="sm"
          class="self-start"
          data-testid="monitor.vulns.unignore"
          @click="unignore"
          >{{ t('monitor.vulns.ignore.unignore') }}</CommonButton
        >
      </template>
      <CommonButton
        v-else-if="!ignoring"
        variant="secondary"
        size="sm"
        class="self-start"
        data-testid="monitor.vulns.ignore"
        @click="ignoring = true"
        >{{ t('monitor.vulns.ignore.action') }}</CommonButton
      >
      <form
        v-else
        class="flex flex-col gap-3"
        data-testid="monitor.vulns.ignore.form"
        @submit.prevent="ignore"
      >
        <label class="flex flex-col gap-1.5 text-sm">
          <span class="text-text-2">{{ t('monitor.vulns.ignore.reason') }}</span>
          <CommonTextarea
            v-model="reason"
            :rows="2"
            :maxlength="500"
            data-testid="monitor.vulns.ignore.reason"
          />
        </label>
        <label class="flex flex-col gap-1.5 text-sm">
          <span class="text-text-2">{{ t('monitor.vulns.ignore.until') }}</span>
          <CommonInput v-model="until" type="date" class="w-44" data-testid="monitor.vulns.ignore.until" />
        </label>
        <label v-if="link" class="text-text flex cursor-pointer items-center gap-2.5 text-sm">
          <CommonCheckbox
            :model-value="team"
            data-testid="monitor.vulns.ignore.team"
            @update:model-value="(checked: boolean | 'indeterminate') => (team = checked === true)"
          />{{ t('monitor.vulns.ignore.team') }}
        </label>
        <p
          v-if="ignoreError"
          role="alert"
          class="text-danger m-0 text-sm"
          data-testid="monitor.vulns.ignore.error"
        >
          {{ errorText(ignoreError, ctx.i18n) }}
        </p>
        <div class="flex gap-2">
          <CommonButton
            type="submit"
            size="sm"
            :disabled="reason.trim() === ''"
            data-testid="monitor.vulns.ignore.confirm"
            >{{ t('monitor.vulns.ignore.confirm') }}</CommonButton
          >
          <CommonButton
            variant="secondary"
            size="sm"
            data-testid="monitor.vulns.ignore.cancel"
            @click="ignoring = false"
            >{{ t('monitor.vulns.ignore.cancel') }}</CommonButton
          >
        </div>
      </form>
    </section>
  </div>
</template>

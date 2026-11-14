<script setup lang="ts">
import { CommonButton, CommonNotice, CommonSpinner } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import StatusPill from '#app/shared/components/StatusPill.vue';
import { formatDateTime } from '#app/shared/dates';
import { useShell } from '#app/shell/use-shell';
import { severityTone } from '../composables/audit';
import { useAuditStore } from '../stores/audit';
import { useServerPageStore } from '../stores/page';

// The Server's Audit tab (deploy Phase 4 plan §3.3, Q6; DEPLOY-40): the last audit when it first shows, and Run audit,
// which reads the Server and changes nothing. Each finding with its severity and what it means; Fix opens the Provision
// tab with the fields that fix it set, for the user to plan and provision there. A partial audit names the reads that
// needed root. Subjects, addresses, process and user names are the Server's own text: they render as text nodes.
// The audit's home is now {applet.monitor}'s Security tab (monitor applet design §2.2, MON-30): a link card leads the
// tab there, and the audit stays below it, served as before.
const { t } = useI18n();
const page = useServerPageStore();
const audit = useAuditStore();
if (page.serverId !== null) void audit.show(page.serverId);

const shown = computed(() => audit.audit);
const busy = computed(() => audit.loading || audit.running);
/** Why Run audit waits: the line under it says the same while the audit loads or runs. */
const busyOff = computed(() =>
  audit.running ? t('deploy.audit.running') : audit.loading ? t('deploy.audit.loading') : null,
);
const needsSudo = computed(() =>
  new Intl.ListFormat(undefined, { type: 'conjunction' }).format(
    (shown.value?.needsSudo ?? []).map((check) => t(`deploy.audit.check.${check}`)),
  ),
);
const ctx = useShell();
const openMonitor = (): void => {
  if (page.serverId !== null)
    void ctx.commands
      .execute('monitor.openServer', { payload: { serverId: page.serverId, tab: 'security' } })
      .catch(() => undefined);
};
const unprompted = (value: boolean | null): string =>
  t(`deploy.audit.unprompted.${value === null ? 'unknown' : value ? 'yes' : 'no'}`);
</script>

<template>
  <section class="grid content-start gap-4 p-4" data-testid="deploy.server.audit">
    <CommonNotice tone="info" data-testid="deploy.audit.monitorLink">
      {{ t('deploy.audit.monitorLink') }}
      <template #action>
        <CommonButton
          variant="secondary"
          size="sm"
          data-testid="deploy.audit.openMonitor"
          @click="openMonitor"
          >{{ t('deploy.audit.openMonitor') }}</CommonButton
        >
      </template>
    </CommonNotice>
    <div class="flex flex-wrap items-center gap-2">
      <p class="text-text-2 min-w-0 flex-1 text-sm">{{ t('deploy.audit.intro') }}</p>
      <CommonButton size="sm" :disabled-reason="busyOff" data-testid="deploy.audit.run" @click="audit.run()">
        {{ shown ? t('deploy.audit.again') : t('deploy.audit.run') }}
      </CommonButton>
    </div>
    <p
      v-if="audit.loading || audit.running"
      class="text-text-2 flex items-center gap-2 text-sm"
      role="status"
      :data-testid="audit.running ? 'deploy.audit.running' : 'deploy.audit.loading'"
    >
      <CommonSpinner class="size-3.5" aria-hidden="true" />
      {{ audit.running ? t('deploy.audit.running') : t('deploy.audit.loading') }}
    </p>
    <ErrorBlock v-if="audit.error" :error="audit.error" :title="t('deploy.audit.error')" />
    <p v-if="!shown && !busy && !audit.error" class="text-text-2 text-sm" data-testid="deploy.audit.empty">
      {{ t('deploy.audit.empty') }}
    </p>
    <template v-if="shown">
      <p class="text-text-3 text-xs" data-testid="deploy.audit.at">
        {{ t('deploy.audit.at', { time: formatDateTime(shown.auditedAt) }) }}
      </p>
      <div
        v-if="shown.partial"
        class="bg-warning-soft grid gap-0.5 rounded-[var(--suite-radius-card)] px-3 py-2 text-sm"
        role="status"
        data-testid="deploy.audit.partial"
      >
        <span>{{ t('deploy.audit.partial', { checks: needsSudo }) }}</span>
        <span class="text-text-2 text-xs">{{
          t('deploy.server.sudoHint', { user: page.server?.user ?? '' })
        }}</span>
      </div>

      <section class="grid gap-1.5" aria-labelledby="deploy-audit-findings">
        <h3 id="deploy-audit-findings" class="text-text text-sm font-medium">
          {{ t('deploy.audit.findings') }}
        </h3>
        <p v-if="shown.findings.length === 0" class="text-text-2 text-sm" data-testid="deploy.audit.clean">
          {{ t(shown.partial ? 'deploy.audit.cleanPartial' : 'deploy.audit.clean') }}
        </p>
        <ul class="grid gap-2">
          <li
            v-for="(finding, index) in shown.findings"
            :key="index"
            class="border-line grid grid-cols-[4.5rem_minmax(0,1fr)_auto] items-start gap-3 border-b pb-2 text-sm last:border-b-0"
            :data-finding="finding.id"
            :data-severity="finding.severity"
            :data-testid="`deploy.audit.finding.${index}`"
          >
            <StatusPill
              :tone="severityTone(finding.severity)"
              :label="t(`deploy.audit.severity.${finding.severity}`)"
            />
            <span class="grid min-w-0 gap-0.5">
              <span class="text-text font-medium break-words">{{
                t(`deploy.audit.finding.${finding.id}.title`, { subject: finding.subject ?? '' })
              }}</span>
              <span class="text-text-2 text-xs">{{ t(`deploy.audit.finding.${finding.id}.text`) }}</span>
            </span>
            <CommonButton
              v-if="finding.fix"
              size="sm"
              variant="outline"
              :data-testid="`deploy.audit.finding.${index}.fix`"
              @click="audit.fix(finding)"
              >{{
                t('deploy.audit.fix', { module: t(`deploy.provision.module.${finding.fix}`) })
              }}</CommonButton
            >
          </li>
        </ul>
      </section>

      <section class="grid gap-1.5" aria-labelledby="deploy-audit-ports" data-testid="deploy.audit.ports">
        <h3 id="deploy-audit-ports" class="text-text text-sm font-medium">{{ t('deploy.audit.ports') }}</h3>
        <p v-if="shown.ports.length === 0" class="text-text-2 text-sm">{{ t('deploy.audit.portsNone') }}</p>
        <ul class="grid gap-1">
          <li
            v-for="(port, index) in shown.ports"
            :key="index"
            class="grid grid-cols-[minmax(0,14rem)_8rem_minmax(0,1fr)] items-center gap-3 text-sm"
            :data-testid="`deploy.audit.port.${index}`"
          >
            <span class="font-mono text-xs break-all">{{
              `${port.address}:${port.port}/${port.protocol}`
            }}</span>
            <span class="text-text-2 truncate">{{ port.process ?? t('deploy.audit.noProcess') }}</span>
            <span class="text-text-2 text-xs">{{
              t(port.public ? 'deploy.audit.everyAddress' : 'deploy.audit.oneAddress')
            }}</span>
          </li>
        </ul>
      </section>

      <section class="grid gap-1.5" aria-labelledby="deploy-audit-sudo">
        <h3 id="deploy-audit-sudo" class="text-text text-sm font-medium">
          {{ t('deploy.audit.sudoUsers') }}
        </h3>
        <p v-if="shown.sudoUsers.length === 0" class="text-text-2 text-sm">
          {{ t('deploy.audit.sudoUsersNone') }}
        </p>
        <ul class="grid gap-1">
          <li
            v-for="(user, index) in shown.sudoUsers"
            :key="user.name"
            class="grid grid-cols-[minmax(0,14rem)_minmax(0,1fr)] items-center gap-3 text-sm"
            :data-testid="`deploy.audit.sudoUser.${index}`"
          >
            <span class="font-mono text-xs break-all">{{ user.name }}</span>
            <span class="text-text-2">{{ unprompted(user.unprompted) }}</span>
          </li>
        </ul>
      </section>

      <p class="text-text-2 text-sm" data-testid="deploy.audit.updates">
        {{
          shown.securityUpdates === null
            ? t('deploy.audit.updatesUnknown')
            : t('deploy.audit.updates', { count: shown.securityUpdates })
        }}
      </p>
    </template>
  </section>
</template>

<script setup lang="ts">
import { CircleCheck, CircleX } from '@lucide/vue';
import { CommonButton, CommonSpinner } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import StatusPill from '#app/shared/components/StatusPill.vue';
import { isFinalRun, runTone } from '../composables/run';
import { useServerPageStore } from '../stores/page';
import { useProvisionStore } from '../stores/provision';
import { useProvisionRunsStore } from '../stores/runs';
import ProfileForm from './ProfileForm.vue';
import ProvisionPlan from './ProvisionPlan.vue';
import ProvisionRun from './ProvisionRun.vue';
import WarningList from './WarningList.vue';

// The Server's Provision tab (deploy Phase 3 plan §3.1, §3.8; DEPLOY-31): deploy.provision.check when it first shows,
// read-only. Each precondition with what the Server said and, when it fails, how to fix it; a failed one leaves nothing
// to plan, so the form waits for Check again. Then the profile form, or the plan once Plan made one. The Server's own
// words (the system it runs, what a module found) render as text. A run on screen takes the tab's place (Provision, or
// a run opened from Activity); a run of this Server that hasn't finished is named above the form, to open. The Audit
// tab's Fix names its finding above the form, whose fields it set (deploy Phase 4 plan §3.3).
const { t } = useI18n();
const page = useServerPageStore();
const provision = useProvisionStore();
/** Why Check again is off: a check on its way. */
const checkingOff = computed(() => (provision.checking ? t('deploy.server.off.checking') : null));
const runs = useProvisionRunsStore();
if (page.serverId !== null) void provision.show(page.serverId);

const unfinished = computed(() => runs.runs.find((run) => !isFinalRun(run.state)) ?? null);
const check = computed(() => provision.check);
const failed = computed(() => check.value?.preconditions.some((p) => p.status === 'fail') ?? false);
</script>

<template>
  <section class="grid content-start gap-4 p-4" data-testid="deploy.server.provision">
    <ProvisionRun v-if="runs.run" />
    <template v-else>
      <div
        v-if="unfinished"
        class="bg-warning-soft flex flex-wrap items-center gap-2 rounded-[var(--suite-radius-card)] px-3 py-2 text-sm"
        role="status"
        data-testid="deploy.provision.unfinished"
      >
        <span class="min-w-0 flex-1">{{ t('deploy.provision.unfinished.text') }}</span>
        <StatusPill
          :tone="runTone(unfinished.state)"
          :label="t(`deploy.provision.runState.${unfinished.state}`)"
        />
        <CommonButton
          size="sm"
          variant="outline"
          data-testid="deploy.provision.unfinished.open"
          @click="runs.open(unfinished.provisionId)"
          >{{ t('deploy.provision.unfinished.open') }}</CommonButton
        >
      </div>
      <p
        v-if="provision.checking"
        class="text-text-2 flex items-center gap-2 text-sm"
        role="status"
        data-testid="deploy.provision.checking"
      >
        <CommonSpinner class="size-3.5" aria-hidden="true" />
        {{ t('deploy.provision.checking') }}
      </p>
      <ErrorBlock
        v-if="provision.checkError"
        :error="provision.checkError"
        :title="t('deploy.provision.error.check')"
      />
      <template v-if="check">
        <section class="grid gap-1.5" aria-labelledby="deploy-provision-preconditions">
          <h3 id="deploy-provision-preconditions" class="text-text text-sm font-medium">
            {{ t('deploy.provision.preconditions') }}
          </h3>
          <ul class="grid gap-1">
            <li
              v-for="item in check.preconditions"
              :key="item.id"
              class="grid grid-cols-[1rem_8rem_minmax(0,1fr)] items-start gap-2 text-sm"
              :data-status="item.status"
              :data-testid="`deploy.provision.precondition.${item.id}`"
            >
              <CircleCheck
                v-if="item.status === 'ok'"
                class="text-success mt-0.5 size-4"
                aria-hidden="true"
              />
              <CircleX v-else class="text-danger mt-0.5 size-4" aria-hidden="true" />
              <span class="text-text-2">{{ t(`deploy.provision.precondition.${item.id}.label`) }}</span>
              <span class="grid min-w-0 gap-0.5">
                <span class="text-text break-words">
                  <span class="sr-only">{{ t(`deploy.provision.status.${item.status}`) }}</span
                  >{{ item.detail }}
                </span>
                <span v-if="item.status === 'fail'" class="text-text-2 text-xs">{{
                  t(`deploy.provision.precondition.${item.id}.hint`, { user: page.server?.user ?? '' })
                }}</span>
              </span>
            </li>
          </ul>
        </section>
        <WarningList
          :warnings="check.warnings"
          prefix="deploy.provision.checkWarning"
          text="deploy.provision.warning"
        />
      </template>
      <div v-if="failed || provision.checkError" class="flex flex-wrap items-center gap-2">
        <p v-if="failed" class="text-text-2 text-sm">{{ t('deploy.provision.fixFirst') }}</p>
        <CommonButton
          size="sm"
          variant="outline"
          :disabled-reason="checkingOff"
          data-testid="deploy.provision.recheck"
          @click="provision.recheck()"
          >{{ t('deploy.provision.recheck') }}</CommonButton
        >
        <span
          v-if="checkingOff"
          class="text-text-3 text-xs"
          data-testid="deploy.provision.recheck.disabledReason"
          >{{ checkingOff }}</span
        >
      </div>
      <template v-else-if="check">
        <p
          v-if="provision.fromAudit?.fix && !provision.plan"
          class="bg-neutral-soft rounded-[var(--suite-radius-card)] px-3 py-2 text-sm"
          role="status"
          data-testid="deploy.provision.fromAudit"
        >
          {{
            t('deploy.provision.fromAudit', {
              finding: t(`deploy.audit.finding.${provision.fromAudit.id}.title`, {
                subject: provision.fromAudit.subject ?? '',
              }),
              module: t(`deploy.provision.module.${provision.fromAudit.fix}`),
            })
          }}
        </p>
        <p
          v-else-if="provision.fromMonitor && !provision.plan"
          class="bg-neutral-soft rounded-[var(--suite-radius-card)] px-3 py-2 text-sm"
          role="status"
          data-testid="deploy.provision.fromMonitor"
        >
          {{
            t('deploy.provision.fromMonitor', {
              module: t(`deploy.provision.module.${provision.fromMonitor}`),
            })
          }}
        </p>
        <ProvisionPlan v-if="provision.plan" />
        <ProfileForm v-else-if="provision.draft" />
      </template>
    </template>
  </section>
</template>

<script setup lang="ts">
import {
  ChevronRight,
  Clock,
  Cpu,
  Database,
  Globe,
  HardDrive,
  KeyRound,
  Lock,
  Package,
  RotateCw,
  Settings2,
  Shield,
  ShieldCheck,
  UserRound,
  type LucideIcon,
} from '@lucide/vue';
import type { ProvisionModulePlan } from '@suite/contracts';
import {
  CommonBadge,
  CommonButton,
  CommonCard,
  CommonChip,
  CommonIconTile,
  type CommonStatusTone,
} from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useNow } from '#app/shell/components/home/age';
import { requestLabel, rungLine, type Tone } from '../composables/view';
import { useProvisionStore } from '../stores/provision';
import OperationList from './OperationList.vue';
import WarningList from './WarningList.vue';

// The provisioning plan (deploy Phase 3 plan §3.3, §3.8; DEPLOY-33; UI design pass v2, board OrbProvision): numbered
// steps on a timeline of module tiles, "Nothing runs until you approve", the firewall's step carrying its lock-out warning, the confirm strip, then
// Discard and Run on <server>. One row per module with its state and what its
// check found (the Server's words, as text), each module's change sets on demand, exactly as they will run (the Phase 2
// operation list, with each file's diff as text), the warnings, the hosts the Server will reach and the rung. Provision
// approves this plan (its hash) once; each change set then runs only if planning it again gives the same operations.
// A plan past its 15 minutes, or one the core no longer holds, swaps Run on <server> for Plan again. The line above it
// says how many change sets it runs on which Server, and that modules which finish stay applied (UI clarity audit 35).
const { t } = useI18n();
const provision = useProvisionStore();
const now = useNow();

const plan = computed(() => provision.plan!);
const expired = computed(() => now.value.getTime() >= Date.parse(plan.value.expiresAt));
const blocked = computed(() => plan.value.rung.rung === 'block');
/** Why Plan again and Apply wait: an answer on its way. A block says so in the plan. */
const busyOff = computed(() => (provision.busy ? t('deploy.server.off.busy') : null));
const rung = computed(() => rungLine(t, plan.value.rung));
/** The change sets Provision runs, every module's. */
const changeSets = computed(() => plan.value.modules.reduce((n, module) => n + module.changeSets.length, 0));

const expanded = shallowRef<ReadonlySet<ProvisionModulePlan['id']>>(new Set());
function toggle(id: ProvisionModulePlan['id']): void {
  const next = new Set(expanded.value);
  if (!next.delete(id)) next.add(id);
  expanded.value = next;
}

/** Each module's icon on its tile. */
const MODULE_ICONS: Partial<Record<ProvisionModulePlan['id'], LucideIcon>> = {
  base: Package,
  user: UserRound,
  ssh: KeyRound,
  swap: HardDrive,
  time: Clock,
  firewall: Shield,
  nginx: Globe,
  php: Cpu,
  composer: Package,
  node: Package,
  database: Database,
  redis: Database,
  supervisor: RotateCw,
  certbot: Lock,
  unattendedUpgrades: ShieldCheck,
  fail2ban: ShieldCheck,
};
/** A step's tile: red for the firewall that could lock you out, the module's state otherwise. */
const tileTone = (module: ProvisionModulePlan): CommonStatusTone =>
  module.id === 'firewall' && module.state === 'apply'
    ? 'danger'
    : module.state === 'done'
      ? 'success'
      : module.state === 'apply'
        ? 'info'
        : 'neutral';

const TONES: Readonly<Record<ProvisionModulePlan['state'], Tone>> = {
  apply: 'warning',
  done: 'success',
  off: 'neutral',
};
</script>

<template>
  <section
    class="grid max-w-4xl gap-4"
    aria-labelledby="deploy-provision-plan"
    data-testid="deploy.provision.planView"
  >
    <div class="flex flex-wrap items-center gap-2">
      <h3 id="deploy-provision-plan" class="text-text text-base font-semibold">
        {{ t('deploy.provision.planTitle', { server: plan.serverName }) }}
      </h3>
      <CommonBadge variant="secondary" class="font-normal">{{
        t('deploy.provision.nothingYet')
      }}</CommonBadge>
    </div>
    <WarningList
      :warnings="plan.warnings"
      prefix="deploy.provision.warning"
      text="deploy.provision.warning"
    />
    <CommonCard class="px-4 py-3">
      <ol class="grid" :aria-label="t('deploy.provision.modules')">
        <li
          v-for="(module, n) in plan.modules"
          :key="module.id"
          class="relative grid grid-cols-[36px_minmax(0,1fr)] gap-x-3 gap-y-2 pb-4 text-sm last:pb-0"
          :data-state="module.state"
          :data-testid="`deploy.provision.module.${module.id}`"
        >
          <span
            v-if="n < plan.modules.length - 1"
            class="bg-line absolute top-9 bottom-0 left-[17px] w-px"
            aria-hidden="true"
          />
          <CommonIconTile :size="36" :tone="tileTone(module)"
            ><component :is="MODULE_ICONS[module.id] ?? Settings2" aria-hidden="true"
          /></CommonIconTile>
          <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 pt-1.5">
            <span class="text-text-3 text-xs tabular-nums" aria-hidden="true">{{ n + 1 }}</span>
            <span class="font-medium" :class="module.state === 'off' ? 'text-text-3' : 'text-text'">{{
              t(`deploy.provision.module.${module.id}`)
            }}</span>
            <CommonBadge :tone="TONES[module.state]">{{
              t(`deploy.provision.moduleState.${module.state}`)
            }}</CommonBadge>
            <CommonBadge
              v-if="module.id === 'firewall' && module.state === 'apply'"
              tone="danger"
              data-testid="deploy.provision.module.firewall.lockout"
              >{{ t('deploy.provision.lockout') }}</CommonBadge
            >
            <CommonChip v-if="module.found !== ''" class="max-w-full">{{ module.found }}</CommonChip>
            <CommonButton
              v-if="module.changeSets.length > 0"
              size="sm"
              variant="ghost"
              class="ml-auto"
              :aria-expanded="expanded.has(module.id)"
              :aria-controls="`deploy-provision-module-${module.id}`"
              :data-testid="`deploy.provision.module.${module.id}.toggle`"
              @click="toggle(module.id)"
            >
              <ChevronRight
                class="size-3.5 transition-transform motion-reduce:transition-none"
                :class="expanded.has(module.id) ? 'rotate-90' : ''"
                aria-hidden="true"
              />
              {{
                t('deploy.provision.changeSets', { n: module.changeSets.length }, module.changeSets.length)
              }}
            </CommonButton>
          </div>
          <p
            v-if="module.id === 'firewall' && module.state === 'apply'"
            class="bg-danger-soft text-danger col-start-2 rounded-md px-2.5 py-1.5 text-xs"
          >
            {{ t('deploy.provision.lockoutHint') }}
          </p>
          <div
            v-if="expanded.has(module.id)"
            :id="`deploy-provision-module-${module.id}`"
            class="col-start-2 grid gap-3"
          >
            <section
              v-for="(changeSet, k) in module.changeSets"
              :key="changeSet.changeSetId"
              class="grid gap-1.5"
              :data-testid="`deploy.provision.module.${module.id}.${k}`"
            >
              <h4 class="text-text-2 text-xs font-medium">{{ requestLabel(t, changeSet.request) }}</h4>
              <WarningList
                :warnings="changeSet.warnings"
                prefix="deploy.changes.warning"
                text="deploy.changes.warning"
                :boxed="false"
              />
              <p v-if="changeSet.operations.length === 0" class="text-text-2 text-xs">
                {{ t('deploy.changes.nothing') }}
              </p>
              <OperationList
                :operations="changeSet.operations"
                :prefix="`deploy.provision.module.${module.id}.${k}`"
              />
            </section>
          </div>
        </li>
      </ol>
    </CommonCard>
    <p
      v-if="plan.serverReaches.length > 0"
      class="text-text-2 text-xs"
      data-testid="deploy.provision.reaches"
    >
      {{ t('deploy.changes.reaches', { hosts: plan.serverReaches.join(' · ') }) }}
    </p>
    <p
      v-if="provision.stale || expired"
      class="bg-warning-soft text-text rounded-[var(--suite-radius-card)] px-3 py-2 text-xs font-medium"
      role="alert"
      data-testid="deploy.provision.stale"
    >
      {{ t(expired ? 'deploy.provision.expired' : 'deploy.provision.changed') }}
    </p>
    <p
      class="bg-warning-soft text-text rounded-[var(--suite-radius-card)] px-3 py-2 text-xs"
      data-testid="deploy.provision.applyHint"
    >
      {{ t('deploy.provision.applyHint', { n: changeSets, server: plan.serverName }, changeSets) }}
    </p>
    <p v-if="busyOff" class="text-text-3 text-xs" data-testid="deploy.provision.apply.disabledReason">
      {{ busyOff }}
    </p>
    <div class="flex flex-wrap items-center gap-2">
      <span class="text-text-2 mr-auto text-xs" data-testid="deploy.provision.rung">{{ rung }}</span>
      <CommonButton variant="outline" data-testid="deploy.provision.discard" @click="provision.discard()">{{
        t('deploy.provision.discard')
      }}</CommonButton>
      <CommonButton
        v-if="provision.stale || expired"
        :disabled-reason="busyOff"
        data-testid="deploy.provision.again"
        @click="provision.again()"
        >{{ t('deploy.provision.again') }}</CommonButton
      >
      <CommonButton
        v-else
        :disabled="blocked"
        :disabled-reason="busyOff"
        data-testid="deploy.provision.apply"
        @click="provision.apply()"
        >{{ t('deploy.provision.runOn', { server: plan.serverName }) }}</CommonButton
      >
    </div>
  </section>
</template>

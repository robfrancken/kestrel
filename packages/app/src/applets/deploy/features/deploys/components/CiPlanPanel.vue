<script setup lang="ts">
import type { DeployCiPlan } from '@suite/contracts';
import { ClipboardCopy } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { ciLogin } from '../composables/ci';
import CiShowText from './CiShowText.vue';

// A push-to-deploy plan, read before anything changes on the Server (deploy Phase 4 plan §3.6; Q11, Q12, #411's
// review): for install and rotate, the new key's fingerprint and the CI secret it goes in, never the key, then the
// script, the key line and the workflow exactly as they will be. It says what CI deploys skip ({brand}'s gate and its
// migration preview), what the committed workflow and the Actions log show, and that clipboard history or sync can
// keep the key. Its apply button names the Server it changes (`server`, empty when unknown) and says that a rotate
// breaks CI until its secret is updated; the deploy rung asks, and main puts the key on the clipboard. An install over
// the key the Server has (Update) `replaces` it, so its button and hint read as a rotate's.
//
// 2.69.0: where the key goes, place by place: each Server (its script and its line; the migrate one runs the
// migrations when there are several) and each jump host login (a line that only opens a tunnel). The secret's wording
// is the CI's: a GitHub environment secret, or a GitLab File-type variable.
const props = defineProps<{
  plan: DeployCiPlan;
  variable: string;
  environment: string;
  server: string;
  busy: boolean;
  replaces: boolean;
  /** A Server's name, by id. */
  name: (serverId: string) => string;
}>();
const emit = defineEmits<{ apply: []; cancel: [] }>();
const { t } = useI18n();
/** Why Apply waits: an answer on its way. */
const applyOff = computed(() => (props.busy ? t('deploy.off.ci') : null));

const revoke = computed(() => props.plan.action === 'revoke');
/** What the apply button says it does to the key: installs one, or replaces the one the Server has. */
const keyAction = computed(() => (props.replaces ? 'rotate' : 'install'));
/** "Install key on web-1 and copy it", or on the server when its name isn't known. */
const applyLabel = computed(() =>
  revoke.value
    ? t('deploy.ci.plan.revoke')
    : props.server === ''
      ? t(`deploy.ci.plan.copyAny.${keyAction.value}`)
      : t(`deploy.ci.plan.copy.${keyAction.value}`, { server: props.server }),
);
/** Every Server the plan changes; a core before 2.69.0 names only the top-level one. */
const servers = computed(() =>
  props.plan.servers.length > 0
    ? props.plan.servers
    : [
        {
          serverId: props.plan.serverId,
          script: props.plan.script,
          keyLine: props.plan.keyLine,
          keyPlace: props.plan.keyPlace,
          migrate: true,
        },
      ],
);
const several = computed(() => servers.value.length > 1);
</script>

<template>
  <section
    class="border-line bg-surface-1 grid gap-3 rounded-[var(--suite-radius-card)] border px-3 py-3 text-xs"
    :aria-label="t(`deploy.ci.plan.title.${plan.action}`)"
    data-testid="deploy.ci.plan"
  >
    <h4 class="text-text text-sm font-semibold">{{ t(`deploy.ci.plan.title.${plan.action}`) }}</h4>
    <p class="text-text-2">{{ t(`deploy.ci.plan.body.${plan.action}`, { environment }) }}</p>

    <dl v-if="!revoke" class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
      <dt class="text-text-2">{{ t('deploy.ci.fingerprintLabel') }}</dt>
      <dd>
        <code class="text-text font-mono break-all" data-testid="deploy.ci.plan.fingerprint">{{
          plan.fingerprint
        }}</code>
      </dd>
      <dt class="text-text-2">{{ t('deploy.ci.variableLabel') }}</dt>
      <dd>
        <code class="text-text font-mono" data-testid="deploy.ci.plan.variable">{{ variable }}</code>
      </dd>
    </dl>
    <p v-if="!revoke" class="text-text-2" data-testid="deploy.ci.plan.secret">
      {{ t(`deploy.ci.plan.secret.${plan.provider}`, { variable, environment: plan.environmentKey }) }}
    </p>

    <p
      v-if="plan.warnings.includes('deployUserSudo')"
      class="bg-warning-soft text-text rounded-md px-2 py-1.5"
      data-testid="deploy.ci.plan.sudo"
    >
      {{ t('deploy.ci.plan.sudo') }}
    </p>
    <template v-if="!revoke">
      <p class="text-text-2" data-testid="deploy.ci.plan.gate">{{ t('deploy.ci.gate') }}</p>
      <p class="text-text-2" data-testid="deploy.ci.plan.exposure">
        {{ t(`deploy.ci.plan.exposure.${plan.provider}`) }}
      </p>
    </template>

    <ul class="grid gap-2" :aria-label="t('deploy.ci.places')" data-testid="deploy.ci.plan.places">
      <li
        v-for="place in servers"
        :key="place.serverId"
        class="grid gap-1"
        :data-testid="`deploy.ci.plan.server.${place.serverId}`"
      >
        <span class="text-text font-medium"
          >{{ name(place.serverId) }}
          <span v-if="several && place.migrate" class="text-text-3 font-normal">{{
            t('deploy.ci.plan.migrates')
          }}</span></span
        >
        <CiShowText
          v-if="place.script !== null"
          :label="t('deploy.ci.plan.show.script')"
          :text="place.script"
          :testid="`deploy.ci.plan.script.${place.serverId}`"
          :show-testid="`deploy.ci.plan.show.script.${place.serverId}`"
        />
        <CiShowText
          v-if="place.keyLine !== null"
          :label="t('deploy.ci.plan.show.keyLine')"
          :text="place.keyLine"
          :testid="`deploy.ci.plan.keyLine.${place.serverId}`"
          :show-testid="`deploy.ci.plan.show.keyLine.${place.serverId}`"
        />
      </li>
      <li
        v-for="(jump, i) in plan.jumps"
        :key="ciLogin(jump)"
        class="grid gap-1"
        :data-testid="`deploy.ci.plan.jump.${i}`"
      >
        <span class="text-text font-mono">{{ ciLogin(jump) }}</span>
        <span class="text-text-2">{{ t(revoke ? 'deploy.ci.plan.jumpRevoke' : 'deploy.ci.plan.jump') }}</span>
        <CiShowText
          v-if="jump.keyLine !== null"
          :label="t('deploy.ci.plan.show.keyLine')"
          :text="jump.keyLine"
          :testid="`deploy.ci.plan.jumpLine.${i}`"
          :show-testid="`deploy.ci.plan.show.jumpLine.${i}`"
        />
      </li>
    </ul>
    <CiShowText
      v-if="plan.workflow"
      :label="t('deploy.ci.plan.show.workflow')"
      :text="plan.workflow.text"
      testid="deploy.ci.plan.workflow"
      show-testid="deploy.ci.plan.show.workflow"
    />

    <div class="flex flex-wrap items-center gap-2">
      <CommonButton
        size="sm"
        :variant="revoke ? 'destructive' : 'default'"
        :disabled-reason="applyOff"
        data-testid="deploy.ci.plan.apply"
        @click="emit('apply')"
      >
        <ClipboardCopy v-if="!revoke" class="size-3.5" aria-hidden="true" />
        {{ applyLabel }}
      </CommonButton>
      <CommonButton size="sm" variant="outline" data-testid="deploy.ci.plan.cancel" @click="emit('cancel')">{{
        t('deploy.ci.plan.cancel')
      }}</CommonButton>
    </div>
    <p v-if="applyOff" class="text-text-3" data-testid="deploy.ci.plan.apply.disabledReason">
      {{ applyOff }}
    </p>
    <p v-if="!revoke" class="text-text-2" data-testid="deploy.ci.plan.applyHint">
      {{ t(`deploy.ci.plan.applyHint.${keyAction}`) }}
    </p>
    <p v-if="!revoke" class="text-text-3" data-testid="deploy.ci.plan.clipboard">
      {{ t('deploy.ci.plan.clipboard') }}
    </p>
  </section>
</template>

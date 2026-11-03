<script setup lang="ts">
import type { DeployCiPlan } from '@suite/contracts';
import { ChevronDown, ClipboardCopy } from '@lucide/vue';
import {
  CommonButton,
  CommonCollapsible,
  CommonCollapsibleContent,
  CommonCollapsibleTrigger,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

// A push-to-deploy plan, read before anything changes on the Server (deploy Phase 4 plan §3.6; Q11, Q12, #411's
// review): for install and rotate, the new key's fingerprint and the CI secret it goes in, never the key, then the
// script, the key line and the workflow exactly as they will be. It says what CI deploys skip ({brand}'s gate and its
// migration preview), what the committed workflow and the Actions log show, and that clipboard history or sync can
// keep the key. Its apply button names the Server it changes (`server`, empty when unknown) and says that a rotate
// breaks CI until its secret is updated; the deploy rung asks, and main puts the key on the clipboard. An install over
// the key the Server has (Update) `replaces` it, so its button and hint read as a rotate's.
const props = defineProps<{
  plan: DeployCiPlan;
  variable: string;
  environment: string;
  server: string;
  busy: boolean;
  replaces: boolean;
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
const sections = computed(() =>
  [
    { id: 'script', text: props.plan.script },
    { id: 'keyLine', text: props.plan.keyLine },
    { id: 'workflow', text: props.plan.workflow?.text ?? null },
  ].filter((section): section is { id: string; text: string } => section.text !== null),
);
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
      {{ t('deploy.ci.plan.secret', { variable, environment: plan.environmentKey }) }}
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
      <p class="text-text-2" data-testid="deploy.ci.plan.exposure">{{ t('deploy.ci.plan.exposure') }}</p>
    </template>

    <CommonCollapsible v-for="section in sections" :key="section.id">
      <CommonCollapsibleTrigger as-child>
        <CommonButton
          size="xs"
          variant="ghost"
          class="justify-self-start"
          :data-testid="`deploy.ci.plan.show.${section.id}`"
        >
          {{ t(`deploy.ci.plan.show.${section.id}`) }}
          <ChevronDown class="size-3" aria-hidden="true" />
        </CommonButton>
      </CommonCollapsibleTrigger>
      <CommonCollapsibleContent>
        <pre
          class="bg-surface-2 text-text max-h-64 overflow-auto rounded-md px-3 py-2 font-mono text-xs break-all whitespace-pre-wrap"
          :data-testid="`deploy.ci.plan.${section.id}`"
          >{{ section.text }}</pre>
      </CommonCollapsibleContent>
    </CommonCollapsible>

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

<script setup lang="ts">
import { IMAGE_STEPS } from '@suite/contracts';
import { Play } from '@lucide/vue';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonNotice,
  CommonSpinner,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useImageRunStore } from '../stores/image-run';
import { useManagerUiStore } from '../stores/ui';

// The Run image dialog (2.73.0; review Phase 3 plan §3.5): the plan of a pull request's image, read before anything
// runs: the image by digest, where it is pulled from, the runtime, the port, every env value that goes in (no secret
// does) and the health check; then pull, start and health as they run. Run image applies it; the core asks, at least
// to confirm, as an image is untrusted.

const { t } = useI18n();
const image = useImageRunStore();
const ui = useManagerUiStore();

const plan = computed(() => image.plan);
const shortDigest = (digest: string): string => `${digest.slice(0, 19)}…`;
const runWhy = computed(() => {
  if (image.planning) return t('sites.image.why.planning');
  if (image.applying) return t('sites.why.busy');
  if (image.plan === null) return image.problem || t('sites.image.why.noPlan');
  return null;
});

function onOpen(next: boolean): void {
  if (!next) image.close();
}

function showSite(): void {
  const run = image.run;
  if (run === null) return;
  image.close();
  ui.select(run.siteId);
}
</script>

<template>
  <CommonDialog :open="image.open" @update:open="onOpen">
    <CommonDialogContent class="max-w-xl" data-testid="sites.image.dialog">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('sites.image.title', { name: plan?.site.name ?? '' }) }}</CommonDialogTitle>
        <CommonDialogDescription>{{ t('sites.image.description') }}</CommonDialogDescription>
      </CommonDialogHeader>

      <CommonNotice v-if="image.changed" tone="needsYou" data-testid="sites.image.changed">
        {{ t('sites.image.changed') }}
      </CommonNotice>
      <CommonNotice v-if="image.problem" tone="failed" data-testid="sites.image.problem">
        {{ image.problem }}
      </CommonNotice>

      <div v-if="image.planning" class="text-text-2 flex items-center gap-2 text-sm">
        <CommonSpinner class="size-4" />{{ t('sites.image.planning') }}
      </div>

      <section v-else-if="image.run" class="grid gap-1" data-testid="sites.image.progress">
        <div
          v-for="step in IMAGE_STEPS"
          :key="step"
          class="flex min-h-9 items-center gap-3 px-1"
          :data-testid="`sites.image.step.${step}`"
        >
          <span class="text-text min-w-0 flex-1">{{ t(`sites.image.step.${step}`) }}</span>
          <span class="text-text-2 text-xs" data-testid="sites.image.step.state">{{
            t(`sites.image.state.${image.run.steps[step]}`)
          }}</span>
        </div>
        <p v-if="image.run.detail" class="text-text-2 text-xs" data-testid="sites.image.detail">
          {{ image.run.detail }}
        </p>
        <p v-if="image.run.outcome" class="text-text-2 text-sm" data-testid="sites.image.outcome">
          {{ t(`sites.image.outcome.${image.run.outcome}`, { url: plan?.site.url ?? '' }) }}
        </p>
      </section>

      <section v-else-if="plan" class="grid gap-3 text-sm" data-testid="sites.image.plan">
        <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
          <dt class="text-text-2">{{ t('sites.image.image') }}</dt>
          <dd class="text-text min-w-0 font-mono text-xs break-all" data-testid="sites.image.image">
            {{ plan.reference }}@{{ shortDigest(plan.digest) }}
          </dd>
          <dt class="text-text-2">{{ t('sites.image.registry') }}</dt>
          <dd class="text-text font-mono text-xs" data-testid="sites.image.registry">{{ plan.registry }}</dd>
          <dt class="text-text-2">{{ t('sites.image.runtime') }}</dt>
          <dd class="text-text" data-testid="sites.image.runtime">
            {{ t(`sites.image.runtimes.${plan.runtime}`) }}
          </dd>
          <dt class="text-text-2">{{ t('sites.image.port') }}</dt>
          <dd class="text-text" data-testid="sites.image.port">
            {{ t('sites.image.portValue', { port: plan.containerPort }) }}
          </dd>
          <dt class="text-text-2">{{ t('sites.image.health') }}</dt>
          <dd class="text-text" data-testid="sites.image.health">
            <code v-if="plan.healthPath" class="font-mono text-xs">{{ plan.healthPath }}</code>
            <template v-else>{{ t('sites.image.healthPort') }}</template>
          </dd>
          <dt class="text-text-2">{{ t('sites.image.url') }}</dt>
          <dd class="text-text font-mono text-xs break-all" data-testid="sites.image.url">
            {{ plan.site.url }}
          </dd>
        </dl>
        <div class="grid gap-1">
          <p class="text-text-2">{{ t('sites.image.env') }}</p>
          <ul class="bg-surface-2 rounded-md px-3 py-2 font-mono text-xs" data-testid="sites.image.env">
            <li v-for="entry in plan.env" :key="entry.key" class="break-all">
              {{ entry.key }}={{ entry.value }}
            </li>
          </ul>
        </div>
        <ul class="text-text-2 grid gap-1 text-xs">
          <li v-for="warning in plan.warnings" :key="warning" :data-testid="`sites.image.warning.${warning}`">
            {{
              t(`sites.image.warning.${warning}`, {
                digest: plan.replaces ? shortDigest(plan.replaces.digest) : '',
              })
            }}
          </li>
        </ul>
      </section>

      <CommonDialogFooter>
        <CommonButton variant="secondary" data-testid="sites.image.close" @click="image.close">
          {{ t('sites.image.close') }}
        </CommonButton>
        <CommonButton
          v-if="!image.run"
          :disabled-reason="runWhy"
          data-testid="sites.image.run"
          @click="image.apply"
        >
          <Play class="size-3.5" aria-hidden="true" />{{ t('sites.image.run') }}
        </CommonButton>
        <CommonButton
          v-if="image.running"
          variant="outline"
          data-testid="sites.image.cancel"
          @click="image.cancel"
        >
          {{ t('sites.image.cancel') }}
        </CommonButton>
        <CommonButton
          v-if="image.run?.outcome === 'ok'"
          data-testid="sites.image.showSite"
          @click="showSite"
          >{{ t('sites.image.showSite') }}</CommonButton
        >
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>

<script setup lang="ts">
import type { SystemStep } from '@suite/contracts';
import { Copy } from '@lucide/vue';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { argvText } from '../composables/recipe-form';
import { certificateIds, fingerprintText, thumbprintText } from '../composables/system';
import { useSystemStore } from '../stores/system';

// A system change's preview (local sites Phase 3 plan §3.2.1): every step exactly as the core will run it, each file's
// path and whole content, each command's argv, and whether it runs as administrator. All of it is text: paths,
// contents and commands come from the core and render as text nodes, never HTML. Turn on, Undo or Undo everything
// runs what is shown, by its hash; Preview only shows. Where {brand} can't ask for admin, the script to run by hand
// takes the confirm's place, with Copy; Check on its row records it afterwards. Trusting the CA names its root by
// SHA-256 and SHA-1, since Windows' own prompt shows the SHA-1 as the thumbprint.
const { t } = useI18n();
const ctx = useShell();
const store = useSystemStore();
const shown = computed(() => store.dialog);

/** Each preview with its steps numbered across the whole dialog (the test ids). */
const sections = computed(() => {
  let n = 0;
  return (shown.value?.previews ?? []).map((preview) => ({
    preview,
    steps: preview.steps.map((step) => ({ step, n: n++ })),
  }));
});
/** The root HTTPS's Turn on writes, by its SHA-256 and SHA-1, once read. */
const certificate = shallowRef<{ sha256: string; sha1: string } | null>(null);
watch(
  () => shown.value?.previews,
  async (previews) => {
    const trust = previews?.find((preview) => preview.kind === 'caTrust' && !preview.undo);
    const ids = trust === undefined ? null : await certificateIds(trust);
    if (shown.value?.previews === previews) certificate.value = ids;
  },
  { immediate: true },
);

const runnable = computed(
  () => shown.value?.act === true && shown.value.previews.some((preview) => !preview.manual),
);
const name = (kind: string): string => t(`sites.system.kind.${kind}.title`);
const title = computed(() => {
  const dialog = shown.value;
  const first = dialog?.previews[0];
  if (!dialog || !first) return '';
  if (dialog.previews.length > 1) return t('sites.system.dialog.undoAll');
  const mode = !dialog.act ? 'look' : first.undo ? 'undo' : 'apply';
  return t(`sites.system.dialog.${mode}`, { name: name(first.kind) });
});
const confirmLabel = computed(() => {
  const previews = shown.value?.previews ?? [];
  if (previews.length > 1) return t('sites.system.undoAll');
  return t(previews[0]?.undo ? 'sites.system.undo' : 'sites.system.apply');
});

const stepTitle = (step: SystemStep): string =>
  step.action === 'run'
    ? t('sites.system.step.run')
    : t(`sites.system.step.${step.action}`, { path: step.path });

async function copy(script: string): Promise<void> {
  await ctx.platform.clipboard.writeText(script);
  ctx.toasts.show({ kind: 'success', title: t('sites.system.manual.copied') });
}
</script>

<template>
  <CommonDialog :open="shown !== null" @update:open="(open: boolean) => !open && store.close()">
    <CommonDialogContent v-if="shown" class="sm:max-w-2xl" data-testid="sites.system.dialog">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ title }}</CommonDialogTitle>
        <CommonDialogDescription>{{ t('sites.system.dialog.description') }}</CommonDialogDescription>
      </CommonDialogHeader>
      <p
        v-if="shown.changed"
        class="bg-warning-soft text-text rounded-[var(--suite-radius-card)] px-3 py-2 text-sm"
        role="alert"
        data-testid="sites.system.dialog.changed"
      >
        {{ t('sites.system.dialog.changed') }}
      </p>
      <div class="-mx-1 grid max-h-[60vh] min-h-0 gap-4 overflow-auto px-1">
        <section
          v-for="{ preview, steps } in sections"
          :key="`${preview.kind}-${preview.undo}`"
          class="grid gap-2"
          :data-testid="`sites.system.dialog.${preview.kind}`"
        >
          <h3 v-if="sections.length > 1" class="text-text-1 text-sm font-medium">{{ name(preview.kind) }}</h3>
          <p v-if="preview.mechanism" class="text-text-2 text-xs">
            {{ t(`sites.system.mechanism.${preview.mechanism}`) }}
          </p>
          <p
            v-if="preview.mechanism === 'sysctl' && !preview.undo"
            class="text-warning text-xs"
            data-testid="sites.system.dialog.systemWide"
          >
            {{ t('sites.system.note.systemWide') }}
          </p>
          <div
            v-if="preview.kind === 'caTrust' && !preview.undo && certificate"
            class="text-text-2 grid gap-1 text-xs"
            data-testid="sites.system.dialog.certificate"
          >
            <p>
              {{
                t('sites.system.dialog.certificate', {
                  sha256: fingerprintText(certificate.sha256),
                  sha1: thumbprintText(certificate.sha1),
                })
              }}
            </p>
            <p v-if="preview.mechanism === 'userRootStore'">{{ t('sites.system.dialog.thumbprint') }}</p>
          </div>
          <p v-if="steps.length === 0" class="text-text-2 text-sm">{{ t('sites.system.dialog.noSteps') }}</p>
          <ol v-else class="grid gap-2" :aria-label="t('sites.system.dialog.steps')">
            <li
              v-for="{ step, n } in steps"
              :key="n"
              class="border-line grid gap-1.5 rounded-[var(--suite-radius-card)] border px-3 py-2"
              :data-testid="`sites.system.dialog.step.${n}`"
            >
              <p class="text-text-1 text-sm break-all">
                {{ stepTitle(step) }}
                <span class="text-text-3 text-xs">{{
                  t(step.admin ? 'sites.system.step.admin' : 'sites.system.step.user')
                }}</span>
              </p>
              <pre
                v-if="step.action === 'writeFile' || step.action === 'replaceFile'"
                class="bg-surface-2 text-text-2 max-h-48 overflow-auto rounded-md px-2 py-1.5 font-mono text-xs whitespace-pre-wrap"
                tabindex="0"
                :aria-label="t('sites.system.step.content', { path: step.path })"
                v-text="step.content"
              />
              <pre
                v-else-if="step.action === 'run'"
                class="bg-surface-2 text-text-2 overflow-auto rounded-md px-2 py-1.5 font-mono text-xs whitespace-pre-wrap"
                v-text="argvText(step.argv)"
              />
            </li>
          </ol>
          <div
            v-if="preview.manual"
            class="grid gap-2"
            :data-testid="`sites.system.dialog.${preview.kind}.manual`"
          >
            <p class="text-text-1 text-sm" role="status">{{ t('sites.system.manual.text') }}</p>
            <pre
              class="bg-surface-2 text-text-2 max-h-48 overflow-auto rounded-md px-2 py-1.5 font-mono text-xs whitespace-pre-wrap"
              tabindex="0"
              :aria-label="t('sites.system.manual.script')"
              :data-testid="`sites.system.dialog.${preview.kind}.script`"
              v-text="preview.script ?? ''"
            />
            <CommonButton
              size="sm"
              variant="outline"
              class="justify-self-start"
              :disabled="preview.script === null"
              :title="preview.script === null ? t('sites.system.manual.why.noScript') : undefined"
              data-testid="sites.system.manual.copy"
              @click="copy(preview.script ?? '')"
            >
              <Copy class="size-3.5" aria-hidden="true" />
              {{ t('sites.system.manual.copy') }}
            </CommonButton>
          </div>
        </section>
      </div>
      <CommonDialogFooter>
        <CommonButton variant="outline" data-testid="sites.system.dialog.cancel" @click="store.close()">{{
          t(runnable ? 'sites.system.dialog.cancel' : 'sites.system.dialog.close')
        }}</CommonButton>
        <CommonButton
          v-if="runnable"
          :disabled="store.busy"
          :title="store.busy ? t('sites.why.busy') : undefined"
          data-testid="sites.system.dialog.confirm"
          @click="store.confirm()"
          >{{ confirmLabel }}</CommonButton
        >
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>

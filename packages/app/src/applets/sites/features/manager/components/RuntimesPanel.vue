<script setup lang="ts">
import type { ManagedRuntime } from '@suite/contracts';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonProgress,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import {
  installPercent,
  installText,
  megabytes,
  runtimeGroups,
  runtimeKey,
  runtimeName,
  runtimeRowId,
} from '../composables/runtimes';
import { useManagedStore } from '../stores/managed';

// The runtimes panel (local sites Phase 3 plan §3.1): what {brand} can download for this computer, and what it has,
// grouped by kind. An available build shows its exact size, its host and its licence before anything downloads; an
// install shows its progress and can be cancelled; an installed runtime shows its disk use, an update when the
// manifest has a newer build of its line, and Delete download…, which asks first and waits while a site or a native
// service uses it.
const { t, locale } = useI18n();
const store = useManagedStore();
const groups = computed(() => runtimeGroups(store.runtimes));

const id = (runtime: ManagedRuntime, part?: string): string =>
  `sites.runtimes.row.${runtimeRowId(runtime)}${part === undefined ? '' : `.${part}`}`;
const running = (runtime: ManagedRuntime) => store.progress.get(runtimeKey(runtime)) ?? null;
const failure = (runtime: ManagedRuntime) => store.failed.get(runtimeKey(runtime)) ?? null;
/** Why Delete download… is off (UI clarity, pass 2), the first reason that holds: its tooltip says so. */
function removeWhy(runtime: ManagedRuntime): string | undefined {
  if (runtime.inUse) return t('sites.runtimes.inUseHint');
  return store.removing === runtimeKey(runtime) ? t('sites.runtimes.why.removing') : undefined;
}

function details(runtime: ManagedRuntime): string {
  if (runtime.state === 'installed') {
    const installed =
      runtime.diskBytes === null
        ? t('sites.runtimes.installed')
        : t('sites.runtimes.installedSize', { size: megabytes(runtime.diskBytes, locale.value) });
    return runtime.inUse ? t('sites.runtimes.inUse', { details: installed }) : installed;
  }
  return t('sites.runtimes.download', {
    size: megabytes(runtime.size, locale.value),
    host: runtime.host,
    licence: runtime.licence,
  });
}

function update(runtime: ManagedRuntime): void {
  if (runtime.update !== null) void store.ask(runtime.kind, runtime.update);
}
</script>

<template>
  <CommonDialog v-model:open="store.open">
    <CommonDialogContent v-if="store.open" class="sm:max-w-xl" data-testid="sites.runtimes.panel">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('sites.runtimes.title') }}</CommonDialogTitle>
        <CommonDialogDescription>{{ t('sites.runtimes.description') }}</CommonDialogDescription>
      </CommonDialogHeader>
      <p v-if="!store.loaded" class="text-text-3 text-sm">{{ t('sites.runtimes.loading') }}</p>
      <div v-else class="-mx-1 max-h-[60vh] min-h-0 overflow-auto px-1">
        <section v-for="group in groups" :key="group.kind" class="pb-3">
          <h3 class="text-text-3 pb-1 text-xs font-medium">{{ t(`sites.runtimes.kind.${group.kind}`) }}</h3>
          <ul class="divide-border divide-y">
            <li
              v-for="runtime in group.rows"
              :key="runtimeKey(runtime)"
              class="flex flex-col gap-1.5 py-2"
              :data-testid="id(runtime)"
            >
              <div class="flex items-center gap-3">
                <div class="min-w-0 flex-1">
                  <p class="text-text-1 text-sm font-medium">{{ runtimeName(t, runtime) }}</p>
                  <p class="text-text-3 truncate text-xs">
                    {{ details(runtime) }}
                  </p>
                </div>
                <template v-if="running(runtime)">
                  <CommonButton
                    size="sm"
                    variant="outline"
                    :data-testid="id(runtime, 'cancel')"
                    @click="store.cancel(runtime)"
                  >
                    {{ t('sites.runtimes.cancel') }}
                  </CommonButton>
                </template>
                <template v-else-if="runtime.state === 'installed'">
                  <CommonButton
                    v-if="runtime.update !== null"
                    size="sm"
                    variant="outline"
                    :data-testid="id(runtime, 'update')"
                    @click="update(runtime)"
                  >
                    {{ t('sites.runtimes.update', { version: runtime.update }) }}
                  </CommonButton>
                  <CommonButton
                    size="sm"
                    variant="ghost"
                    :disabled="runtime.inUse || store.removing === runtimeKey(runtime)"
                    :title="removeWhy(runtime)"
                    :data-testid="id(runtime, 'remove')"
                    @click="store.remove(runtime)"
                  >
                    {{ t('sites.runtimes.remove') }}
                  </CommonButton>
                </template>
                <CommonButton
                  v-else
                  size="sm"
                  variant="outline"
                  :data-testid="id(runtime, 'install')"
                  @click="store.ask(runtime.kind, runtime.version)"
                >
                  {{ t('sites.runtimes.install') }}
                </CommonButton>
              </div>
              <div
                v-if="running(runtime)"
                class="flex items-center gap-3"
                :data-testid="id(runtime, 'progress')"
              >
                <CommonProgress
                  :model-value="installPercent(running(runtime)!)"
                  class="h-1.5 flex-1"
                  :aria-label="installText(t, running(runtime)!)"
                />
                <span class="text-text-2 shrink-0 text-xs" aria-live="polite">{{
                  installText(t, running(runtime)!)
                }}</span>
              </div>
              <p v-else-if="failure(runtime)" class="text-danger text-xs" role="alert">
                {{
                  t(`sites.runtimes.problem.${failure(runtime)!.problem ?? 'network'}`, {
                    detail: failure(runtime)!.detail ?? '',
                  })
                }}
              </p>
            </li>
          </ul>
        </section>
      </div>
    </CommonDialogContent>
  </CommonDialog>
</template>

<script setup lang="ts">
import type { ManagedRuntime } from '@suite/contracts';
import { Download, ShieldCheck, Trash2 } from '@lucide/vue';
import {
  CommonBadge,
  CommonButton,
  CommonChip,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonProgress,
} from '@suite/ui-kit';
import { computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import {
  failureText,
  installPercent,
  installText,
  megabytes,
  runtimeGroups,
  runtimeKey,
  runtimeName,
  runtimeRowId,
  runtimeUse,
} from '../composables/runtimes';
import { useManagedStore } from '../stores/managed';
import { useNativeStore } from '../stores/native';
import { useSitesStore } from '../stores/sites';

// The runtimes panel (local sites Phase 3 plan §3.1; UI design pass v2, board OutRuntimes; each runtime's
// size as a chip, Installed or In use as a badge): what {brand} can download for this computer, and what it has,
// grouped by kind. An available build shows its exact size, its host and its licence before anything downloads; an
// install shows its progress and can be cancelled; an installed runtime shows its disk use, an update when the
// manifest has a newer build of its line, and Delete download…, which asks first and waits while a site or a native
// service uses it. Under In use, what uses it by name (hunt 7): the native services are read as the panel opens.
const { t, locale } = useI18n();
const store = useManagedStore();
const sites = useSitesStore();
const native = useNativeStore();
const groups = computed(() => runtimeGroups(store.runtimes));
watch(
  () => store.open,
  (open) => void (open && native.load()),
  { immediate: true },
);
const usedBy = (runtime: ManagedRuntime): string | null =>
  runtimeUse(t, runtime, sites.sites, native.services, locale.value);

const id = (runtime: ManagedRuntime, part?: string): string =>
  `sites.runtimes.row.${runtimeRowId(runtime)}${part === undefined ? '' : `.${part}`}`;
const running = (runtime: ManagedRuntime) => store.progress.get(runtimeKey(runtime)) ?? null;
const failure = (runtime: ManagedRuntime) => store.failed.get(runtimeKey(runtime)) ?? null;
/** Why Delete download… is off (UI clarity, pass 2), the first reason that holds: its tooltip says so. */
function removeWhy(runtime: ManagedRuntime): string | undefined {
  if (runtime.inUse) return t('sites.runtimes.inUseHint');
  return store.removing === runtimeKey(runtime) ? t('sites.runtimes.why.removing') : undefined;
}

/** Its size on disk, or where a download comes from; whether it's installed or in use is the badge. */
function details(runtime: ManagedRuntime): string {
  if (runtime.state === 'installed')
    return runtime.diskBytes === null
      ? t('sites.runtimes.installed')
      : t('sites.runtimes.onDisk', { size: megabytes(runtime.diskBytes, locale.value) });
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
      <CommonDialogHeader class="flex-row items-start gap-3 text-left">
        <div class="grid min-w-0 gap-1">
          <CommonDialogTitle>{{ t('sites.runtimes.title') }}</CommonDialogTitle>
          <!-- One statement of the check, the same here and in the footer (hunt 7). -->
          <CommonDialogDescription
            >{{ t('sites.runtimes.description') }} {{ t('sites.runtimes.checked') }}</CommonDialogDescription
          >
        </div>
      </CommonDialogHeader>
      <p v-if="!store.loaded" class="text-text-3 text-sm">{{ t('sites.runtimes.loading') }}</p>
      <div v-else class="-mx-1 max-h-[60vh] min-h-0 overflow-auto px-1">
        <section v-for="group in groups" :key="group.kind" class="pb-3">
          <h3 class="text-text-3 pb-1 text-xs font-medium tracking-wide uppercase">
            {{ t(`sites.runtimes.kind.${group.kind}`) }}
          </h3>
          <ul class="grid gap-0.5">
            <li
              v-for="runtime in group.rows"
              :key="runtimeKey(runtime)"
              class="flex flex-col gap-1.5 px-1 py-2"
              :data-testid="id(runtime)"
            >
              <div class="flex items-center gap-3">
                <div class="grid min-w-0 flex-1 justify-items-start gap-1">
                  <p class="text-text text-sm font-medium">{{ runtimeName(t, runtime) }}</p>
                  <CommonChip class="max-w-full">{{ details(runtime) }}</CommonChip>
                  <p
                    v-if="runtime.state === 'installed' && usedBy(runtime)"
                    class="text-text-2 text-xs"
                    :data-testid="id(runtime, 'usedBy')"
                  >
                    {{ usedBy(runtime) }}
                  </p>
                </div>
                <CommonBadge
                  v-if="runtime.state === 'installed'"
                  :tone="runtime.inUse ? 'success' : 'neutral'"
                  >{{
                    t(runtime.inUse ? 'sites.runtimes.inUseBadge' : 'sites.runtimes.installed')
                  }}</CommonBadge
                >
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
                    :disabled-reason="removeWhy(runtime)"
                    :data-testid="id(runtime, 'remove')"
                    @click="store.remove(runtime)"
                  >
                    <Trash2 class="size-3.5" aria-hidden="true" />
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
                  <Download class="size-3.5" aria-hidden="true" />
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
                {{ failureText(t, failure(runtime)!) }}
              </p>
            </li>
          </ul>
        </section>
      </div>
      <p class="text-text-3 flex items-center gap-2 text-xs" data-testid="sites.runtimes.checked">
        <ShieldCheck class="size-3.5 shrink-0" aria-hidden="true" />
        {{ t('sites.runtimes.checked') }}
      </p>
    </CommonDialogContent>
  </CommonDialog>
</template>

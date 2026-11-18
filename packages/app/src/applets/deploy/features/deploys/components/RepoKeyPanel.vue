<script setup lang="ts">
import type { DeployRepoKeyState, DeployTarget } from '@suite/contracts';
import { Copy, ShieldCheck } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { tryCore } from '../composables/context';
import { preferredHostKey, serverParams } from '../composables/env';
import { useTargetsStore } from '../stores/targets';

// The deploy key (deploy Phase 2 plan §3.6, DEPLOY-19): created on the Server, whose private half never leaves it. The
// panel shows only the public half and its fingerprint, to add to the repository host as a read-only deploy key; and
// the git host's key fingerprints as the Server scanned them, beside a note to compare them with the host's published
// ones before Trust appends the one shown to the Server's known_hosts.
const props = defineProps<{ target: DeployTarget; serverId: string | null }>();
const { t } = useI18n();
const ctx = useShell();
const store = useTargetsStore();

const state = shallowRef<DeployRepoKeyState | null>(null);
const busy = shallowRef(false);
/** Why Create deploy key and Trust wait: an answer on its way. */
const busyOff = computed(() => (busy.value ? t('deploy.off.repoKey') : null));

const where = () => serverParams(store.projectId ?? '', props.target, props.serverId);

async function load(): Promise<void> {
  if (store.projectId === null) return;
  const found = await tryCore('deploy.error.repoKey', () => ctx.core.deploy.repoKey.get(where()));
  if (found) state.value = found;
}
void load();

const hostKey = computed(() => preferredHostKey(state.value?.host?.fingerprints ?? []));

async function run(title: string, call: () => Promise<unknown>): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  const done = await tryCore(title, () => call().then(() => true));
  busy.value = false;
  if (done) await load();
}

const create = (): Promise<void> =>
  run('deploy.error.repoKey', () => ctx.core.deploy.repoKey.create(where()));

function trust(): Promise<void> {
  const key = hostKey.value;
  if (!key) return Promise.resolve();
  return run('deploy.error.trustHost', () =>
    ctx.core.deploy.repoKey.trustHost({ ...where(), fingerprint: key.fingerprint }),
  );
}

async function copy(): Promise<void> {
  const key = state.value?.key;
  if (!key) return;
  await ctx.platform.clipboard.writeText(key.publicKey);
  ctx.toasts.show({ kind: 'success', title: t('deploy.repoKey.copied') });
}
</script>

<template>
  <section class="grid gap-2" data-testid="deploy.repoKey">
    <h3 class="text-text text-sm font-semibold">{{ t('deploy.repoKey.title') }}</h3>
    <p v-if="busyOff" class="text-text-3 text-xs" data-testid="deploy.repoKey.disabledReason">
      {{ busyOff }}
    </p>
    <template v-if="state">
      <template v-if="state.key">
        <code
          class="bg-surface-2 text-text block rounded-md px-3 py-2 font-mono text-xs break-all"
          data-testid="deploy.repoKey.public"
          >{{ state.key.publicKey }}</code
        >
        <p class="text-text-2 text-xs">
          {{ t('deploy.repoKey.fingerprintLabel') }}
          <code class="text-text font-mono" data-testid="deploy.repoKey.fingerprint">{{
            state.key.fingerprint
          }}</code>
        </p>
        <div class="flex flex-wrap items-center gap-2">
          <CommonButton size="sm" variant="outline" data-testid="deploy.repoKey.copy" @click="copy">
            <Copy class="size-3.5" aria-hidden="true" />
            {{ t('deploy.repoKey.copy') }}
          </CommonButton>
          <span class="text-text-3 text-xs">{{ t('deploy.repoKey.addIt') }}</span>
        </div>
      </template>
      <div v-else class="flex flex-wrap items-center gap-2">
        <span class="text-text-2 text-xs">{{ t('deploy.repoKey.none') }}</span>
        <CommonButton
          size="sm"
          :disabled-reason="busyOff"
          data-testid="deploy.repoKey.create"
          @click="create"
          >{{ t('deploy.repoKey.create') }}</CommonButton
        >
      </div>
      <div
        class="border-line grid gap-1.5 rounded-md border px-3 py-2 text-xs"
        data-testid="deploy.repoKey.host"
      >
        <template v-if="state.host">
          <p class="text-text font-medium">
            {{ t('deploy.repoKey.host', { host: `${state.host.name}:${state.host.port}` }) }}
          </p>
          <p v-if="state.host.known" class="text-text-2 flex items-center gap-1.5">
            <ShieldCheck class="size-3.5" aria-hidden="true" />
            {{ t('deploy.repoKey.trusted') }}
          </p>
          <template v-else>
            <ul class="grid gap-0.5">
              <li
                v-for="key in state.host.fingerprints"
                :key="key.fingerprint"
                class="flex flex-wrap gap-x-2"
              >
                <span class="text-text-2 w-16">{{ key.type }}</span>
                <code class="text-text font-mono break-all">{{ key.fingerprint }}</code>
              </li>
            </ul>
            <p class="text-text-2" data-testid="deploy.repoKey.compare">{{ t('deploy.repoKey.compare') }}</p>
            <CommonButton
              v-if="hostKey"
              size="sm"
              variant="outline"
              class="justify-self-start"
              :disabled-reason="busyOff"
              data-testid="deploy.repoKey.trustHost"
              @click="trust"
              >{{ t('deploy.repoKey.trust', { type: hostKey.type }) }}</CommonButton
            >
          </template>
        </template>
        <p v-else class="text-text-2">{{ t('deploy.repoKey.noHost') }}</p>
      </div>
    </template>
  </section>
</template>

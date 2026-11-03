<script setup lang="ts">
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonSpinner,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { extensionsState, keyChanged } from '../composables/parity';
import { useProject } from '../composables/project';
import { useParityStore } from '../stores/parity';
import { useSitesStore } from '../stores/sites';

// Parity with the server (local sites Phase 3 plan §3.5, workflow 12, PR 17): a local site against an environment's
// server, by `.env` key names and whether each is set, PHP's version and the extensions that differ. No value is ever
// shown, as none reaches the app. Opening it reads nothing: Compare opens the SSH session, which may ask about the
// server's host key or for a password (review of #360). Trouble reads plainly: no linked server, no deploy recipe,
// couldn't read the server, no readable .env; extensions are "not compared" unless both PHPs are known.
const { t } = useI18n();
const store = useParityStore();
const sites = useSitesStore();
const project = useProject(() => store.query?.projectId ?? null);
const environments = computed(() => project.value?.environments.filter((env) => env.tag !== 'local') ?? []);
const siteName = computed(() => {
  const id = store.query?.siteId;
  const named = store.result?.site?.name ?? (id === undefined ? undefined : sites.byId(id)?.name);
  return named ?? project.value?.name ?? '';
});
const environmentName = computed(
  () =>
    environments.value.find((env) => env.key === store.query?.environmentKey)?.name ??
    store.query?.environmentKey ??
    '',
);
const result = computed(() => store.result);
const extensions = computed(() => (result.value === null ? null : extensionsState(result.value)));
const side = (state: string) => t(`sites.parity.state.${state}`);
</script>

<template>
  <CommonDialog :open="store.query !== null" @update:open="(open: boolean) => !open && store.close()">
    <CommonDialogContent v-if="store.query" class="sm:max-w-2xl" data-testid="sites.parity.view">
      <CommonDialogHeader>
        <CommonDialogTitle>{{
          t('sites.parity.title', { site: siteName, environment: environmentName })
        }}</CommonDialogTitle>
        <CommonDialogDescription>{{ t('sites.parity.description') }}</CommonDialogDescription>
      </CommonDialogHeader>

      <div class="flex flex-wrap items-end gap-3">
        <div class="grid gap-1.5">
          <CommonLabel for="sites-parity-environment">{{ t('sites.parity.environment') }}</CommonLabel>
          <CommonNativeSelect
            id="sites-parity-environment"
            :model-value="store.query.environmentKey"
            class="w-48"
            data-testid="sites.parity.environment"
            @change="store.setEnvironment(($event.target as HTMLSelectElement).value)"
          >
            <CommonNativeSelectOption v-for="env in environments" :key="env.key" :value="env.key">{{
              env.name
            }}</CommonNativeSelectOption>
          </CommonNativeSelect>
        </div>
        <CommonButton
          :disabled="store.comparing"
          :title="store.comparing ? t('sites.parity.why.comparing') : undefined"
          data-testid="sites.parity.refresh"
          @click="store.compare()"
        >
          <CommonSpinner v-if="store.comparing" class="size-3.5" aria-hidden="true" />
          {{ t(result ? 'sites.parity.compareAgain' : 'sites.parity.compare') }}
        </CommonButton>
      </div>
      <p v-if="!result" class="text-text-2 text-xs">{{ t('sites.parity.connects') }}</p>

      <div v-if="result" class="grid max-h-[60vh] gap-3 overflow-auto text-xs">
        <ul
          v-if="result.problems.length > 0"
          class="grid gap-1"
          data-testid="sites.parity.problem"
          role="status"
        >
          <li v-for="problem in result.problems" :key="problem" class="text-warning">
            {{ t(`sites.parity.problem.${problem}`) }}
          </li>
        </ul>

        <p data-testid="sites.parity.php">
          {{
            t(`sites.parity.php.${result.php.match}`, {
              local: result.php.local ?? t('sites.parity.unknown'),
              server: result.php.server ?? t('sites.parity.unknown'),
            })
          }}
        </p>

        <div data-testid="sites.parity.extensions">
          <p class="text-text-2">{{ t(`sites.parity.extensions.${extensions}`) }}</p>
          <ul v-if="extensions === 'differ'" class="grid gap-0.5">
            <li v-for="extension in result.extensions" :key="extension.name" class="font-mono">
              {{
                t(
                  extension.local
                    ? 'sites.parity.extensions.localOnly'
                    : 'sites.parity.extensions.serverOnly',
                  {
                    name: extension.name,
                  },
                )
              }}
            </li>
          </ul>
        </div>

        <p v-if="result.localEnv === 'missing'" class="text-text-2">
          {{ t('sites.parity.localEnvMissing') }}
        </p>
        <p v-if="result.serverEnv === 'missing'" class="text-text-2">
          {{ t('sites.parity.serverEnvMissing') }}
        </p>
        <p v-else-if="result.serverEnv === 'unknown'" class="text-text-2">
          {{ t('sites.parity.serverEnvUnknown') }}
        </p>
        <table v-if="result.env.length > 0" class="w-full">
          <thead>
            <tr class="text-text-2 text-left">
              <th class="font-normal">{{ t('sites.parity.key') }}</th>
              <th class="font-normal">{{ t('sites.parity.here') }}</th>
              <th class="font-normal">{{ t('sites.parity.there', { environment: environmentName }) }}</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="row in result.env"
              :key="row.key"
              :class="keyChanged(row) ? 'text-warning' : ''"
              :data-changed="keyChanged(row) ? 'true' : 'false'"
              :data-testid="`sites.parity.env.${row.key}`"
            >
              <td class="font-mono">{{ row.key }}</td>
              <td>{{ side(row.local) }}</td>
              <td>{{ side(row.server) }}</td>
            </tr>
          </tbody>
        </table>
        <p v-if="result.truncated" class="text-text-3">{{ t('sites.parity.truncated') }}</p>
      </div>
    </CommonDialogContent>
  </CommonDialog>
</template>

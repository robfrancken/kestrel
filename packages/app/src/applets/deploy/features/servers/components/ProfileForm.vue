<script setup lang="ts">
import { PROVISION_DATABASES, PROVISION_ROOT_LOGINS } from '@suite/contracts';
import {
  CommonButton,
  CommonCheckbox,
  CommonInput,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonSwitch,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import {
  nodeChoices,
  PROVISION_PHP_VERSIONS,
  type NodeChoice,
  type ProfileField,
} from '../composables/provision';
import { sizeOf, unitText } from '../composables/view';
import { useServerPageStore } from '../stores/page';
import { useProvisionStore } from '../stores/provision';
import AuthorizedKeys from './AuthorizedKeys.vue';

// The provisioning profile (deploy Phase 3 plan §3.1, §5.1; DEPLOY-32), as the user edits it: PHP versions and the CLI
// default, the database, Redis, Node, the deploy user and its keys, root login, swap, the time zone, unattended
// upgrades and fail2ban. It holds no secret. Plan reads it with the contract's schema and names the first field it
// gets wrong; the core checks every value again where it renders. On a Server linked to Project environments, the
// Environment select picks the one the plan is for (WP 15.19): its timeline and protection rung, else the Server's tag.
const { t } = useI18n();
const page = useServerPageStore();
const provision = useProvisionStore();
/** Why Plan waits: an answer on its way. */
const busyOff = computed(() => (provision.busy ? t('deploy.server.off.busy') : null));

const draft = computed(() => provision.draft!);
const facts = computed(() => provision.check?.facts ?? null);
/** Root logs in here: turning root login off would lock this login out (`rootLoginInUse`). */
const rootIsLogin = computed(() => page.server?.user === 'root');
const cliVersions = computed(() => [...draft.value.php].reverse());

/** The Project environments linked to this Server, which a plan can be for instead of its own tag. */
const linked = computed(() => page.state?.environments ?? []);
const contextKey = (env: { projectId: string; environmentKey: string }): string =>
  `${env.projectId}/${env.environmentKey}`;
/** The select's value: '' for the Server's own tag. */
const chosen = computed({
  get: () => (provision.context === null ? '' : contextKey(provision.context)),
  set: (value: string) => {
    const env = linked.value.find((candidate) => contextKey(candidate) === value);
    provision.context = env ? { projectId: env.projectId, environmentKey: env.environmentKey } : null;
  },
});

const nodeLabel = (choice: NodeChoice): string =>
  choice === 'none' || choice === 'archive'
    ? t(`deploy.provision.node.${choice}`)
    : t('deploy.provision.node.nodesource', { major: choice.slice('nodesource-'.length) });

const swapHint = computed(() => {
  const kb = facts.value?.swapKb ?? 0;
  if (kb === 0) return t('deploy.provision.hint.swapNone');
  const { unit, value } = sizeOf(kb);
  return t('deploy.provision.hint.swapActive', { size: unitText(value, unit) });
});

const invalid = (field: ProfileField): true | undefined => (provision.invalid === field ? true : undefined);
const describedBy = (field: ProfileField): string | undefined =>
  provision.invalid === field ? 'deploy-provision-invalid' : undefined;

const ROW = 'grid gap-1.5 sm:grid-cols-[11rem_minmax(0,24rem)] sm:items-center sm:gap-4';
const SWITCHES = ['redis', 'unattendedUpgrades', 'fail2ban'] as const;
</script>

<template>
  <form class="grid max-w-3xl gap-4" data-testid="deploy.provision.form" @submit.prevent="provision.submit()">
    <h3 class="text-text text-sm font-medium">{{ t('deploy.provision.profile.title') }}</h3>
    <fieldset class="grid gap-1.5">
      <legend class="text-text mb-1.5 text-sm font-medium">{{ t('deploy.provision.profile.php') }}</legend>
      <div class="flex flex-wrap gap-x-4 gap-y-2">
        <span v-for="version in PROVISION_PHP_VERSIONS" :key="version" class="flex items-center gap-1.5">
          <CommonCheckbox
            :id="`deploy-provision-php-${version}`"
            :model-value="draft.php.includes(version)"
            :aria-invalid="invalid('php')"
            :data-testid="`deploy.provision.profile.php.${version}`"
            @update:model-value="(on) => provision.togglePhp(version, on === true)"
          />
          <CommonLabel :for="`deploy-provision-php-${version}`" class="text-sm">{{
            t('deploy.provision.profile.phpVersion', { version })
          }}</CommonLabel>
        </span>
      </div>
    </fieldset>
    <div :class="ROW">
      <CommonLabel for="deploy-provision-cliDefault">{{
        t('deploy.provision.profile.cliDefault')
      }}</CommonLabel>
      <CommonNativeSelect
        id="deploy-provision-cliDefault"
        v-model="draft.cliDefault"
        size="form"
        class="w-full"
        :disabled="draft.php.length === 0"
        :aria-invalid="invalid('cliDefault')"
        data-testid="deploy.provision.profile.cliDefault"
      >
        <CommonNativeSelectOption v-for="version in cliVersions" :key="version" :value="version">{{
          t('deploy.provision.profile.phpVersion', { version })
        }}</CommonNativeSelectOption>
      </CommonNativeSelect>
      <p
        v-if="draft.php.length === 0"
        class="text-text-3 text-xs sm:col-start-2"
        data-testid="deploy.provision.profile.cliDefault.disabledReason"
      >
        {{ t('deploy.server.off.cliDefault') }}
      </p>
    </div>
    <div :class="ROW">
      <CommonLabel for="deploy-provision-database">{{ t('deploy.provision.profile.database') }}</CommonLabel>
      <CommonNativeSelect
        id="deploy-provision-database"
        v-model="draft.database"
        size="form"
        class="w-full"
        data-testid="deploy.provision.profile.database"
      >
        <CommonNativeSelectOption v-for="database in PROVISION_DATABASES" :key="database" :value="database">{{
          t(`deploy.provision.database.${database}`)
        }}</CommonNativeSelectOption>
      </CommonNativeSelect>
    </div>
    <div :class="ROW">
      <CommonLabel for="deploy-provision-node">{{ t('deploy.provision.profile.node') }}</CommonLabel>
      <CommonNativeSelect
        id="deploy-provision-node"
        v-model="draft.node"
        size="form"
        class="w-full"
        data-testid="deploy.provision.profile.node"
      >
        <CommonNativeSelectOption v-for="choice in nodeChoices(draft.node)" :key="choice" :value="choice">{{
          nodeLabel(choice)
        }}</CommonNativeSelectOption>
      </CommonNativeSelect>
    </div>
    <div :class="ROW">
      <CommonLabel for="deploy-provision-deployUser">{{
        t('deploy.provision.profile.deployUser')
      }}</CommonLabel>
      <CommonInput
        id="deploy-provision-deployUser"
        v-model="draft.deployUser"
        size="form"
        class="w-full font-mono"
        autocomplete="off"
        spellcheck="false"
        :aria-invalid="invalid('deployUser')"
        :aria-describedby="describedBy('deployUser')"
        data-testid="deploy.provision.profile.deployUser"
      />
    </div>
    <AuthorizedKeys />
    <div :class="ROW">
      <CommonLabel for="deploy-provision-rootLogin">{{
        t('deploy.provision.profile.rootLogin')
      }}</CommonLabel>
      <div class="grid gap-1">
        <CommonNativeSelect
          id="deploy-provision-rootLogin"
          v-model="draft.rootLogin"
          size="form"
          class="w-full"
          :aria-describedby="rootIsLogin ? 'deploy-provision-rootLogin-hint' : undefined"
          data-testid="deploy.provision.profile.rootLogin"
        >
          <CommonNativeSelectOption
            v-for="login in PROVISION_ROOT_LOGINS"
            :key="login"
            :value="login"
            :disabled="login === 'no' && rootIsLogin"
            >{{ t(`deploy.provision.rootLogin.${login}`) }}</CommonNativeSelectOption
          >
        </CommonNativeSelect>
        <p v-if="rootIsLogin" id="deploy-provision-rootLogin-hint" class="text-text-3 text-xs">
          {{ t('deploy.provision.hint.rootLogin') }}
        </p>
      </div>
    </div>
    <div :class="ROW">
      <CommonLabel for="deploy-provision-swapMiB">{{ t('deploy.provision.profile.swapMiB') }}</CommonLabel>
      <div class="grid gap-1">
        <CommonInput
          id="deploy-provision-swapMiB"
          v-model="draft.swapMiB"
          size="form"
          class="w-full"
          inputmode="numeric"
          autocomplete="off"
          :aria-invalid="invalid('swapMiB')"
          aria-describedby="deploy-provision-swapMiB-hint"
          data-testid="deploy.provision.profile.swapMiB"
        />
        <p id="deploy-provision-swapMiB-hint" class="text-text-3 text-xs">{{ swapHint }}</p>
      </div>
    </div>
    <div :class="ROW">
      <CommonLabel for="deploy-provision-timezone">{{ t('deploy.provision.profile.timezone') }}</CommonLabel>
      <div class="grid gap-1">
        <CommonInput
          id="deploy-provision-timezone"
          v-model="draft.timezone"
          size="form"
          class="w-full font-mono"
          autocomplete="off"
          spellcheck="false"
          :aria-invalid="invalid('timezone')"
          :aria-describedby="facts?.timezone ? 'deploy-provision-timezone-hint' : undefined"
          data-testid="deploy.provision.profile.timezone"
        />
        <p v-if="facts?.timezone" id="deploy-provision-timezone-hint" class="text-text-3 text-xs">
          {{ t('deploy.provision.hint.timezone', { timezone: facts.timezone }) }}
        </p>
      </div>
    </div>
    <div v-for="name in SWITCHES" :key="name" class="flex items-center gap-2">
      <CommonSwitch
        :id="`deploy-provision-${name}`"
        v-model="draft[name]"
        :data-testid="`deploy.provision.profile.${name}`"
      />
      <CommonLabel :for="`deploy-provision-${name}`">{{ t(`deploy.provision.profile.${name}`) }}</CommonLabel>
    </div>
    <p
      v-if="provision.invalid"
      id="deploy-provision-invalid"
      class="text-danger text-sm"
      role="alert"
      data-testid="deploy.provision.invalid"
    >
      {{ t(`deploy.provision.invalid.${provision.invalid}`) }}
    </p>
    <div v-if="linked.length > 0" :class="ROW">
      <CommonLabel for="deploy-provision-context">{{ t('deploy.provision.context.label') }}</CommonLabel>
      <CommonNativeSelect
        id="deploy-provision-context"
        v-model="chosen"
        size="form"
        class="w-full"
        aria-describedby="deploy-provision-context-hint"
        data-testid="deploy.provision.context"
      >
        <CommonNativeSelectOption value="">{{
          t('deploy.provision.context.own', {
            tag: t(`shell.environment.${page.server?.environment ?? 'production'}`),
          })
        }}</CommonNativeSelectOption>
        <CommonNativeSelectOption v-for="env in linked" :key="contextKey(env)" :value="contextKey(env)">{{
          t('deploy.server.environment', env)
        }}</CommonNativeSelectOption>
      </CommonNativeSelect>
      <p id="deploy-provision-context-hint" class="text-text-3 text-xs sm:col-start-2">
        {{ t('deploy.provision.context.hint') }}
      </p>
    </div>
    <div class="flex flex-wrap items-center gap-2">
      <CommonButton type="submit" :disabled-reason="busyOff" data-testid="deploy.provision.plan">{{
        t('deploy.provision.planAction')
      }}</CommonButton>
      <span v-if="busyOff" class="text-text-3 text-xs" data-testid="deploy.provision.plan.disabledReason">{{
        busyOff
      }}</span>
    </div>
  </form>
</template>

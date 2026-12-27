<script setup lang="ts">
import { toSuiteError, type KubeContext, type KubeTarget, type SuiteError } from '@suite/contracts';
import {
  CommonButton,
  CommonInput,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
} from '@suite/ui-kit';
import { refDebounced } from '@vueuse/core';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import FileInput from '#app/shared/components/FileInput.vue';
import { useShell } from '#app/shell/use-shell';
import { useConnectionDraftStore } from '../stores/draft';
import FieldError from './FieldError.vue';
import { httpPortThroughTunnel } from './rules';
import { useCloudFormStore } from './store';
import { cloudGuidance } from './validation';

// A Kubernetes port-forward (WP 5.19 plan §3.10): the kubeconfig (the default, or a file picked through the key-file
// grant), then its context, namespace and target, each listed by the core for the one before it, and the port.
//
// Q9 and change 8: a context whose user signs in with an `exec` plugin runs that command whenever kubectl talks to the
// cluster, so for such a context nothing lists its namespaces or targets until the user has seen the command (shown as
// text, exactly as the kubeconfig writes it, with secret-named flags' values masked by the core) and pressed "Load
// namespaces". A user with an `auth-provider` (oidc) comes back with `signIn: null` and lists at once: kubectl only
// refreshes a token over the network for it, and runs no local command.
defineProps<{ errors: Record<string, string> }>();
const store = useConnectionDraftStore();
const cloud = useCloudFormStore();
const ctx = useShell();
const { t } = useI18n();

/** A DNS-1123 label, as `connections.cloud.kubeTargets` takes it: anything else isn't asked for. */
const NAMESPACE = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;

const tunnel = computed(() => (store.draft?.tunnel?.kind === 'kubernetes' ? store.draft.tunnel : null));
const contexts = shallowRef<KubeContext[] | null>(null);
const namespaces = shallowRef<string[] | null>(null);
const listable = shallowRef(true);
const targets = shallowRef<KubeTarget[] | null>(null);
const failure = shallowRef<SuiteError | null>(null);
/** The contexts whose sign-in command the user has seen and allowed to run, by kubeconfig and name. */
const allowed = shallowRef<ReadonlySet<string>>(new Set());

const kubeconfig = computed(() => tunnel.value?.kubeconfig ?? null);
const context = computed(() => tunnel.value?.context ?? null);
const contextKey = computed(() => `${kubeconfig.value ?? ''}\n${context.value ?? ''}`);
const selected = computed(() => contexts.value?.find((c) => c.name === context.value) ?? null);
const signIn = computed(() => selected.value?.signIn ?? null);
/** Waits for "Load namespaces": the context signs in with a command the user hasn't let run yet. */
const waiting = computed(() => signIn.value !== null && !allowed.value.has(contextKey.value));
const commandLine = computed(() =>
  signIn.value ? [signIn.value.command, ...signIn.value.args].join(' ') : '',
);
const target = computed(() =>
  tunnel.value && tunnel.value.resource.name !== ''
    ? `${tunnel.value.resource.kind}/${tunnel.value.resource.name}`
    : '',
);
const ports = computed(
  () => targets.value?.find((item) => `${item.kind}/${item.name}` === target.value)?.ports ?? [],
);
const httpPort = computed(() => httpPortThroughTunnel(store.draft?.engine ?? ''));

/** A picker's failure: a refused parameter marks its field; anything else shows under the fields. */
function fail(error: unknown): void {
  if (!cloud.refuse(error, 'tunnel')) failure.value = toSuiteError(error);
}

// Each list's answers are dropped once a newer question is out, so a slow answer never fills a newer choice.
const asked = { contexts: 0, namespaces: 0, targets: 0 };

async function listContexts(path: string | null): Promise<void> {
  const question = ++asked.contexts;
  contexts.value = null;
  failure.value = null;
  try {
    const { contexts: list } = await ctx.core.connections.cloud.kubeContexts({ kubeconfig: path });
    if (question !== asked.contexts || !tunnel.value) return;
    contexts.value = list;
    // A new tunnel takes the kubeconfig's current context, so the connection doesn't move with `use-context`.
    if (tunnel.value.context === null) {
      const current = list.find((c) => c.current) ?? list[0];
      if (current) tunnel.value.context = current.name;
    }
  } catch (error) {
    if (question === asked.contexts) fail(error);
  }
}

async function listNamespaces(): Promise<void> {
  const question = ++asked.namespaces;
  asked.targets++;
  namespaces.value = null;
  targets.value = null;
  listable.value = true;
  if (!tunnel.value || contexts.value === null || waiting.value) return;
  try {
    const answer = await ctx.core.connections.cloud.kubeNamespaces({
      kubeconfig: kubeconfig.value,
      context: context.value,
    });
    if (question !== asked.namespaces) return;
    namespaces.value = answer.namespaces;
    listable.value = answer.listable;
  } catch (error) {
    if (question === asked.namespaces) fail(error);
  }
}

async function listTargets(namespace: string): Promise<void> {
  const question = ++asked.targets;
  targets.value = null;
  if (!tunnel.value || contexts.value === null || waiting.value || !NAMESPACE.test(namespace)) return;
  try {
    const { targets: list } = await ctx.core.connections.cloud.kubeTargets({
      kubeconfig: kubeconfig.value,
      context: context.value,
      namespace,
    });
    if (question === asked.targets) targets.value = list;
  } catch (error) {
    if (question === asked.targets) fail(error);
  }
}

// In order: the kubeconfig lists contexts; the context (once allowed) lists namespaces; the namespace lists targets.
const typedKubeconfig = refDebounced(kubeconfig, 300);
watch(typedKubeconfig, (path) => void listContexts(path), { immediate: true });
watch([contextKey, contexts, waiting], () => void listNamespaces());
const typedNamespace = refDebounced(
  computed(() => tunnel.value?.namespace ?? ''),
  300,
);
watch([typedNamespace, namespaces, waiting], ([namespace]) => void listTargets(namespace));

function setKubeconfig(path: string | null): void {
  if (tunnel.value) tunnel.value.kubeconfig = path;
}

/** Another context: its own namespace (or `default`), and no target until one is chosen there. */
function chooseContext(name: string): void {
  if (!tunnel.value) return;
  tunnel.value.context = name;
  tunnel.value.namespace = contexts.value?.find((c) => c.name === name)?.namespace ?? 'default';
  tunnel.value.resource = { kind: tunnel.value.resource.kind, name: '' };
}

function setNamespace(namespace: string): void {
  if (!tunnel.value) return;
  tunnel.value.namespace = namespace.trim();
}

/** A listed target, `kind/name`: the remote port becomes its first. */
function chooseTarget(value: string): void {
  const chosen = targets.value?.find((item) => `${item.kind}/${item.name}` === value);
  if (!tunnel.value) return;
  if (!chosen) {
    tunnel.value.resource = { kind: tunnel.value.resource.kind, name: '' };
    return;
  }
  tunnel.value.resource = { kind: chosen.kind, name: chosen.name };
  const first = chosen.ports[0];
  if (first) tunnel.value.remotePort = first.port;
}

function setRemotePort(value: string | number): void {
  if (tunnel.value) tunnel.value.remotePort = String(value).trim() === '' ? Number.NaN : Number(value);
}

function loadNamespaces(): void {
  allowed.value = new Set([...allowed.value, contextKey.value]);
}

/** The current value stays choosable when the list doesn't name it (a saved choice the cluster no longer lists). */
const withCurrent = (values: string[], current: string): string[] =>
  current === '' || values.includes(current) ? values : [current, ...values];
const namespaceChoices = computed(() => withCurrent(namespaces.value ?? [], tunnel.value?.namespace ?? ''));
const targetChoices = computed(() =>
  withCurrent(
    (targets.value ?? []).map((item) => `${item.kind}/${item.name}`),
    target.value,
  ),
);
const guidance = computed(() => cloudGuidance(failure.value));
</script>

<template>
  <div v-if="tunnel" class="grid gap-2">
    <div class="grid gap-1">
      <CommonLabel for="connections-cloud-kube-kubeconfig">{{
        t('connections.cloud.kube.kubeconfig')
      }}</CommonLabel>
      <FileInput
        id="connections-cloud-kube-kubeconfig"
        size="form"
        test-id="connections.cloud.kube.kubeconfig"
        grant="key"
        :model-value="tunnel.kubeconfig"
        :placeholder="t('connections.cloud.kube.kubeconfigPlaceholder')"
        :invalid="errors['tunnel.kubeconfig'] !== undefined"
        @update:model-value="setKubeconfig"
      />
      <FieldError :errors="errors" field="tunnel.kubeconfig" />
    </div>
    <div class="grid gap-1">
      <CommonLabel for="connections-cloud-kube-context">{{
        t('connections.cloud.kube.context')
      }}</CommonLabel>
      <CommonNativeSelect
        id="connections-cloud-kube-context"
        size="form"
        class="w-full"
        :model-value="tunnel.context ?? ''"
        :disabled="contexts === null"
        data-testid="connections.cloud.kube.context"
        @change="(e: Event) => chooseContext((e.target as HTMLSelectElement).value)"
      >
        <CommonNativeSelectOption v-for="item in contexts ?? []" :key="item.name" :value="item.name">{{
          item.name
        }}</CommonNativeSelectOption>
      </CommonNativeSelect>
      <FieldError :errors="errors" field="tunnel.context" />
    </div>
    <div v-if="signIn" class="grid gap-1.5 rounded-md border p-2 text-xs">
      <p data-testid="connections.cloud.kube.signIn">
        {{ t('connections.cloud.kube.signsInWith') }}
        <code class="font-mono break-words">{{ commandLine }}</code>
      </p>
      <template v-if="waiting">
        <p class="text-muted-foreground">{{ t('connections.cloud.kube.waiting') }}</p>
        <CommonButton
          type="button"
          variant="outline"
          size="sm"
          class="justify-self-start"
          data-testid="connections.cloud.kube.loadNamespaces"
          @click="loadNamespaces"
          >{{ t('connections.cloud.kube.loadNamespaces') }}</CommonButton
        >
      </template>
    </div>
    <div class="grid grid-cols-2 gap-2">
      <div class="grid gap-1">
        <CommonLabel for="connections-cloud-kube-namespace">{{
          t('connections.cloud.kube.namespace')
        }}</CommonLabel>
        <CommonNativeSelect
          v-if="namespaces !== null && listable"
          id="connections-cloud-kube-namespace"
          size="form"
          class="w-full"
          :model-value="tunnel.namespace"
          data-testid="connections.cloud.kube.namespace"
          @change="(e: Event) => setNamespace((e.target as HTMLSelectElement).value)"
        >
          <CommonNativeSelectOption v-for="name in namespaceChoices" :key="name" :value="name">{{
            name
          }}</CommonNativeSelectOption>
        </CommonNativeSelect>
        <CommonInput
          v-else
          id="connections-cloud-kube-namespace"
          size="form"
          :model-value="tunnel.namespace"
          :aria-invalid="errors['tunnel.namespace'] !== undefined || undefined"
          data-testid="connections.cloud.kube.namespace"
          @update:model-value="(v) => setNamespace(String(v))"
        />
        <p v-if="namespaces !== null && !listable" class="text-muted-foreground text-xs">
          {{ t('connections.cloud.kube.notListable') }}
        </p>
        <FieldError :errors="errors" field="tunnel.namespace" />
      </div>
      <div class="grid gap-1">
        <CommonLabel for="connections-cloud-kube-target">{{
          t('connections.cloud.kube.target')
        }}</CommonLabel>
        <CommonNativeSelect
          v-if="targets !== null"
          id="connections-cloud-kube-target"
          size="form"
          class="w-full"
          :model-value="target"
          data-testid="connections.cloud.kube.target"
          @change="(e: Event) => chooseTarget((e.target as HTMLSelectElement).value)"
        >
          <CommonNativeSelectOption value="">{{
            t('connections.cloud.kube.chooseTarget')
          }}</CommonNativeSelectOption>
          <CommonNativeSelectOption v-for="choice in targetChoices" :key="choice" :value="choice">{{
            choice
          }}</CommonNativeSelectOption>
        </CommonNativeSelect>
        <div v-else class="flex gap-1.5">
          <CommonNativeSelect
            size="form"
            :model-value="tunnel.resource.kind"
            :aria-label="t('connections.cloud.kube.targetKind')"
            data-testid="connections.cloud.kube.targetKind"
            @change="
              (e: Event) =>
                tunnel && (tunnel.resource.kind = (e.target as HTMLSelectElement).value as 'pod' | 'service')
            "
          >
            <CommonNativeSelectOption value="service">{{
              t('connections.cloud.kube.service')
            }}</CommonNativeSelectOption>
            <CommonNativeSelectOption value="pod">{{
              t('connections.cloud.kube.pod')
            }}</CommonNativeSelectOption>
          </CommonNativeSelect>
          <CommonInput
            id="connections-cloud-kube-target"
            size="form"
            class="flex-1"
            :model-value="tunnel.resource.name"
            :aria-invalid="errors['tunnel.resource.name'] !== undefined || undefined"
            data-testid="connections.cloud.kube.targetName"
            @update:model-value="(v) => tunnel && (tunnel.resource.name = String(v).trim())"
          />
        </div>
        <FieldError :errors="errors" field="tunnel.resource.name" />
      </div>
    </div>
    <div class="grid gap-1">
      <CommonLabel for="connections-cloud-kube-remotePort">{{
        t('connections.cloud.kube.remotePort')
      }}</CommonLabel>
      <CommonInput
        id="connections-cloud-kube-remotePort"
        size="form"
        type="number"
        class="w-32"
        list="connections-cloud-kube-ports"
        :model-value="Number.isNaN(tunnel.remotePort) ? '' : String(tunnel.remotePort)"
        :aria-invalid="errors['tunnel.remotePort'] !== undefined || undefined"
        data-testid="connections.cloud.kube.remotePort"
        @update:model-value="setRemotePort"
      />
      <datalist id="connections-cloud-kube-ports">
        <option v-for="item in ports" :key="item.port" :value="item.port">{{ item.name ?? '' }}</option>
      </datalist>
      <FieldError :errors="errors" field="tunnel.remotePort" />
      <p
        v-if="httpPort !== null"
        class="text-muted-foreground text-xs"
        data-testid="connections.cloud.kube.httpPort"
      >
        {{ t('connections.cloud.httpPort', { port: httpPort, engine: store.driver?.displayName ?? '' }) }}
      </p>
    </div>
    <div
      v-if="failure"
      class="text-destructive grid gap-0.5 text-xs"
      data-testid="connections.cloud.kube.error"
    >
      <p>{{ failure.message }}</p>
      <p v-if="guidance">{{ t(guidance) }}</p>
      <p v-if="failure.hint">{{ failure.hint }}</p>
    </div>
    <p class="text-muted-foreground text-xs" data-testid="connections.cloud.explain.kubernetes">
      {{ t('connections.cloud.explain.kubernetes') }}
    </p>
  </div>
</template>

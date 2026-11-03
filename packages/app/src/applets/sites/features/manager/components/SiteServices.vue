<script setup lang="ts">
import type { Site, SiteServicePort } from '@suite/contracts';
import { CircleAlert, Container, Play, Plus, ScrollText, Server, Square, X } from '@lucide/vue';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
} from '@suite/ui-kit';
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import StatusPill from '#app/shared/components/StatusPill.vue';
import { nativeTone, siteNativeName } from '../composables/native';
import { canAddServices, isUp, serviceTone, startable } from '../composables/services';
import { useNativeStore } from '../stores/native';
import { useServicesStore } from '../stores/services';
import AddServicesDialog from './AddServicesDialog.vue';

// The Services tab (local sites design §8, §11.1, SITES-12): the container runtime and where the services come from,
// each service with its state, ports, Start or Stop and its logs, Start all, and Add services for a site whose project
// has no compose file; then the native instances its .env points at (Phase 3 plan §3.3). Container output is untrusted
// text: it renders as text, never HTML.
const props = defineProps<{ site: Site }>();
const { t } = useI18n();
const store = useServicesStore();
const native = useNativeStore();

watch(
  () => props.site.id,
  (siteId) => void store.show(siteId),
  { immediate: true },
);
onBeforeUnmount(() => store.hide());

const listed = computed(() => (store.siteId === props.site.id ? store.services : null));
const ready = computed(() => listed.value?.runtime.state === 'ready');
const toStart = computed(() => (listed.value ? startable(listed.value) : []));
const adding = shallowRef(false);
// Why the buttons are off (UI clarity, pass 2): their tooltip says so.
const why = computed(() => (store.busy ? t('sites.why.busy') : undefined));

const runtimeText = computed(() => {
  const runtime = listed.value?.runtime;
  if (!runtime) return '';
  const tool = runtime.tool === null ? '' : t(`sites.services.tool.${runtime.tool}`);
  return t(`sites.services.runtimeState.${runtime.state}`, { tool, version: runtime.version ?? '' });
});

const sourceText = computed(() => {
  const source = listed.value?.source;
  return source ? t(`sites.services.sourceKind.${source.kind}`, { file: source.file ?? '' }) : '';
});

const portText = (port: SiteServicePort): string =>
  t('sites.services.port', {
    host: port.hostIp === '' ? '0.0.0.0' : port.hostIp,
    published: port.published,
    target: port.target,
  });
</script>

<template>
  <div class="grid content-start gap-4 px-4 py-3" data-testid="sites.services">
    <p v-if="listed === null" class="text-text-3 text-xs" role="status">{{ t('sites.services.loading') }}</p>
    <template v-else>
      <div class="grid gap-1 text-xs">
        <p class="text-text-2 flex items-start gap-2" data-testid="sites.services.runtime">
          <Container class="mt-px size-3.5 shrink-0" aria-hidden="true" />
          <span class="min-w-0 break-words">{{ runtimeText }}</span>
        </p>
        <template v-if="ready">
          <p class="text-text-2" data-testid="sites.services.source">
            {{ sourceText }}
            <span v-if="listed.source.sail"> {{ t('sites.services.sail') }}</span>
          </p>
          <p
            v-if="listed.loopbackOnly !== 'notNeeded' && listed.services.length > 0"
            class="flex items-start gap-2"
            :class="listed.loopbackOnly === 'unsupported' ? 'text-warning' : 'text-text-3'"
            data-testid="sites.services.loopback"
          >
            <CircleAlert
              v-if="listed.loopbackOnly === 'unsupported'"
              class="mt-px size-3.5 shrink-0"
              aria-hidden="true"
            />
            {{
              t(`sites.services.loopbackOnly.${listed.loopbackOnly}`, {
                version: listed.runtime.version ?? '',
              })
            }}
          </p>
        </template>
      </div>

      <div v-if="ready" class="flex items-center gap-1.5">
        <CommonButton
          v-if="toStart.length > 0"
          size="sm"
          :disabled="store.busy"
          :title="why"
          data-testid="sites.services.startAll"
          @click="store.start()"
        >
          <Play class="size-3.5" aria-hidden="true" />
          {{ t('sites.services.startAll') }}
        </CommonButton>
        <CommonButton
          v-if="canAddServices(listed)"
          size="sm"
          variant="outline"
          :disabled="store.busy"
          :title="why"
          data-testid="sites.services.add"
          @click="adding = true"
        >
          <Plus class="size-3.5" aria-hidden="true" />
          {{ t('sites.services.addServices') }}
        </CommonButton>
      </div>

      <section v-if="listed.services.length > 0" class="grid gap-1" :aria-label="t('sites.services.title')">
        <h3 class="text-text-3 text-caption font-medium tracking-wide uppercase">
          {{ t('sites.services.title') }}
        </h3>
        <ul class="divide-line-faint grid divide-y">
          <li
            v-for="service in listed.services"
            :key="service.name"
            class="flex min-w-0 items-center gap-3 py-1.5 text-xs"
            :data-testid="`sites.services.${service.name}`"
          >
            <span class="w-24 shrink-0 truncate font-mono font-medium">{{ service.name }}</span>
            <StatusPill
              :tone="serviceTone(service)"
              :label="
                t(`sites.services.state.${service.health === 'unhealthy' ? 'unhealthy' : service.state}`)
              "
            />
            <span class="text-text-3 min-w-0 truncate font-mono" :title="service.image ?? ''">{{
              service.image ?? ''
            }}</span>
            <span
              class="text-text-2 ml-auto shrink-0 font-mono"
              :data-testid="`sites.services.${service.name}.ports`"
              >{{ service.ports.map(portText).join(', ') }}</span
            >
            <CommonButton
              size="sm"
              variant="ghost"
              class="h-6 shrink-0"
              :disabled="store.busy"
              :title="why"
              :aria-label="
                t(isUp(service) ? 'sites.services.stopOne' : 'sites.services.startOne', {
                  name: service.name,
                })
              "
              :data-testid="`sites.services.${service.name}.toggle`"
              @click="store.toggle(service.name)"
            >
              <component :is="isUp(service) ? Square : Play" class="size-3.5" aria-hidden="true" />
              {{ t(isUp(service) ? 'sites.services.stop' : 'sites.services.start') }}
            </CommonButton>
            <CommonButton
              size="sm"
              variant="ghost"
              class="h-6 shrink-0"
              :aria-label="t('sites.services.logsOf', { name: service.name })"
              :data-testid="`sites.services.${service.name}.logs`"
              @click="store.readLogs(service.name)"
            >
              <ScrollText class="size-3.5" aria-hidden="true" />
              {{ t('sites.services.logs') }}
            </CommonButton>
          </li>
        </ul>
      </section>
      <p
        v-else-if="ready && listed.source.kind === 'none'"
        class="text-text-2 text-xs"
        data-testid="sites.services.empty"
      >
        {{ t('sites.services.none') }}
      </p>

      <section
        v-if="listed.native.length > 0"
        class="grid gap-1"
        :aria-label="t('sites.services.native.title')"
        data-testid="sites.services.native"
      >
        <div class="flex items-center gap-2">
          <h3 class="text-text-3 text-caption font-medium tracking-wide uppercase">
            {{ t('sites.services.native.title') }}
          </h3>
          <CommonButton
            size="sm"
            variant="ghost"
            class="ml-auto h-6"
            data-testid="sites.services.native.open"
            @click="native.show()"
          >
            <Server class="size-3.5" aria-hidden="true" />
            {{ t('sites.services.native.open') }}
          </CommonButton>
        </div>
        <ul class="divide-line-faint grid divide-y">
          <li
            v-for="service in listed.native"
            :key="service.id"
            class="flex min-w-0 items-center gap-3 py-1.5 text-xs"
            :data-testid="`sites.services.native.${service.id}`"
          >
            <span class="w-24 shrink-0 truncate font-medium">{{ siteNativeName(t, service) }}</span>
            <StatusPill :tone="nativeTone(service.state)" :label="t(`sites.native.state.${service.state}`)" />
            <span v-if="service.port !== null" class="text-text-2 ml-auto shrink-0 font-mono">{{
              t('sites.native.address', { port: service.port })
            }}</span>
          </li>
        </ul>
      </section>

      <section
        v-if="store.log"
        class="grid gap-1"
        :aria-label="t('sites.services.logsOf', { name: store.log.service })"
      >
        <div class="flex items-center gap-2">
          <h3 class="text-text-3 text-caption font-medium tracking-wide uppercase">
            {{ t('sites.services.logsOf', { name: store.log.service }) }}
          </h3>
          <span v-if="store.log.truncated" class="text-text-3 text-xs">{{
            t('sites.services.truncated')
          }}</span>
          <CommonButton
            size="sm"
            variant="ghost"
            class="ml-auto h-6"
            :aria-label="t('sites.services.closeLogsOf', { name: store.log.service })"
            :title="t('sites.services.closeLogsOf', { name: store.log.service })"
            data-testid="sites.services.log.close"
            @click="store.log = null"
          >
            <X class="size-3.5" aria-hidden="true" />
          </CommonButton>
        </div>
        <pre
          role="log"
          tabindex="0"
          class="bg-surface-2 text-text-2 focus-visible:ring-ring max-h-80 overflow-auto rounded-md p-3 font-mono text-[11.5px] leading-[18px] outline-none focus-visible:ring-2"
          data-testid="sites.services.log"
          v-text="store.log.lines.length > 0 ? store.log.lines.join('\n') : t('sites.services.noLogs')"
        />
      </section>
    </template>

    <CommonDialog
      :open="store.lanConfirm !== null"
      @update:open="(open: boolean) => !open && (store.lanConfirm = null)"
    >
      <CommonDialogContent
        v-if="store.lanConfirm"
        class="sm:max-w-md"
        data-testid="sites.services.lanConfirm"
      >
        <CommonDialogHeader>
          <CommonDialogTitle>{{ t('sites.services.lan.title') }}</CommonDialogTitle>
          <CommonDialogDescription>{{
            t('sites.services.lan.description', { version: listed?.runtime.version ?? '' })
          }}</CommonDialogDescription>
        </CommonDialogHeader>
        <ul class="grid gap-1 font-mono text-xs" data-testid="sites.services.lanConfirm.ports">
          <li v-for="entry in store.lanConfirm.ports" :key="`${entry.service}:${entry.port.published}`">
            {{ t('sites.services.lan.port', { service: entry.service, port: portText(entry.port) }) }}
          </li>
        </ul>
        <CommonDialogFooter>
          <CommonButton
            variant="ghost"
            data-testid="sites.services.lanConfirm.cancel"
            @click="store.lanConfirm = null"
            >{{ t('sites.services.lan.cancel') }}</CommonButton
          >
          <CommonButton
            variant="destructive"
            data-testid="sites.services.lanConfirm.submit"
            @click="store.confirmLan()"
            >{{ t('sites.services.lan.confirm') }}</CommonButton
          >
        </CommonDialogFooter>
      </CommonDialogContent>
    </CommonDialog>

    <AddServicesDialog v-model:open="adding" />
  </div>
</template>

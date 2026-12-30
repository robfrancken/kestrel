<script setup lang="ts">
import type { Site, SiteServicePort } from '@suite/contracts';
import { CircleAlert, Container, Play, Plus, ScrollText, Server, Square, X } from '@lucide/vue';
import {
  CommonBadge,
  CommonButton,
  CommonCard,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonMetaLine,
} from '@suite/ui-kit';
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { nativeTone, siteNativeName } from '../composables/native';
import { canAddServices, isUp, runtimeAsked, serviceTone, startable } from '../composables/services';
import { useNativeStore } from '../stores/native';
import { useServicesStore } from '../stores/services';
import AddServicesDialog from './AddServicesDialog.vue';

// The Services tab (local sites design §8, §11.1, SITES-12; UI design pass v2, board OutServices): the container
// runtime and where the services come from, Start all (the tab's one main button), then a grid of cards: each service
// with its state badge, image and ports in one quiet line, and its logs and a quieter Start or Stop in a footer; the native instances its .env points at (Phase 3
// plan §3.3); and Add services as a dashed card for a site whose project has no compose file. Container output is untrusted
// text: it renders as text, never HTML. #886's follow-up (2.80.0): a generated web UI the user's edits left outside the
// router gets a warning that says what that means, and how to fix it.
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
/** Without a compose file nothing asked Docker or Podman (hunt 7 S1): no runtime line, only where services come from. */
const asked = computed(() => (listed.value ? runtimeAsked(listed.value) : false));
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

/** A generated web UI's name: Mailpit's, or the S3 storage console. */
const uiName = (service: string): string =>
  service === 'mailpit' || service === 's3' ? t(`sites.services.exposedUi.${service}`) : service;

const portText = (port: SiteServicePort): string =>
  t('sites.services.port', {
    host: port.hostIp === '' ? '0.0.0.0' : port.hostIp,
    published: port.published,
    target: port.target,
  });
</script>

<template>
  <div class="grid content-start gap-4 px-8 py-3" data-testid="sites.services">
    <p v-if="listed === null" class="text-text-3 text-xs" role="status">{{ t('sites.services.loading') }}</p>
    <template v-else>
      <div class="grid gap-1 text-xs">
        <p v-if="asked" class="text-text-2 flex items-start gap-2" data-testid="sites.services.runtime">
          <Container class="mt-px size-3.5 shrink-0" aria-hidden="true" />
          <span class="min-w-0 break-words">{{ runtimeText }}</span>
        </p>
        <template v-if="ready || !asked">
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
          <p
            v-for="ui in listed.exposedUis"
            :key="ui.service"
            role="note"
            class="text-warning flex items-start gap-2"
            :data-testid="`sites.services.exposedUi.${ui.service}`"
          >
            <CircleAlert class="mt-px size-3.5 shrink-0" aria-hidden="true" />
            {{ t('sites.services.exposedUi.text', { name: uiName(ui.service), port: ui.port }) }}
          </p>
        </template>
      </div>

      <div v-if="ready" class="flex items-center gap-1.5">
        <CommonButton
          v-if="toStart.length > 0"
          size="sm"
          :disabled-reason="why"
          data-testid="sites.services.startAll"
          @click="store.start()"
        >
          <Play class="size-3.5" aria-hidden="true" />
          {{ t('sites.services.startAll') }}
        </CommonButton>
      </div>

      <section
        v-if="listed.services.length > 0 || listed.native.length > 0 || canAddServices(listed)"
        class="grid gap-3 sm:grid-cols-2"
        :aria-label="t('sites.services.title')"
      >
        <CommonCard
          v-for="service in listed.services"
          :key="service.name"
          class="gap-3 px-4 py-3.5"
          :data-testid="`sites.services.${service.name}`"
        >
          <div class="flex items-center gap-3">
            <!-- A name in the body font, as a native service's is; mono is for its image and ports. -->
            <span class="text-text min-w-0 flex-1 truncate font-semibold">{{ service.name }}</span>
            <CommonBadge :tone="serviceTone(service)">{{
              t(`sites.services.state.${service.health === 'unhealthy' ? 'unhealthy' : service.state}`)
            }}</CommonBadge>
          </div>
          <CommonMetaLine class="text-xs">
            <span
              v-if="service.image"
              class="min-w-0 truncate font-mono"
              translate="no"
              :title="service.image"
              >{{ service.image }}</span
            >
            <span
              v-if="service.ports.length > 0"
              class="font-mono"
              translate="no"
              :data-testid="`sites.services.${service.name}.ports`"
              >{{ service.ports.map(portText).join(', ') }}</span
            >
          </CommonMetaLine>
          <div class="border-line-faint flex items-center justify-end gap-1.5 border-t pt-2.5">
            <CommonButton
              size="sm"
              variant="ghost"
              :aria-label="t('sites.services.logsOf', { name: service.name })"
              :data-testid="`sites.services.${service.name}.logs`"
              @click="store.readLogs(service.name)"
            >
              <ScrollText class="size-3.5" aria-hidden="true" />
              {{ t('sites.services.logs') }}
            </CommonButton>
            <CommonButton
              size="sm"
              :variant="isUp(service) ? 'outline' : 'secondary'"
              :disabled-reason="why"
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
          </div>
        </CommonCard>
        <CommonCard
          v-for="service in listed.native"
          :key="service.id"
          class="gap-3 px-4 py-3.5"
          :data-testid="`sites.services.native.${service.id}`"
        >
          <div class="flex items-center gap-3">
            <span class="text-text min-w-0 flex-1 truncate font-semibold">{{
              siteNativeName(t, service)
            }}</span>
            <CommonBadge :tone="nativeTone(service.state)">{{
              t(`sites.native.state.${service.state}`)
            }}</CommonBadge>
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <CommonBadge tone="success" :dot="false">{{ t('sites.services.native.envPoints') }}</CommonBadge>
            <span v-if="service.port !== null" class="text-text-2 font-mono text-xs">{{
              t('sites.native.address', { port: service.port })
            }}</span>
          </div>
          <div class="border-line-faint flex items-center justify-end gap-1.5 border-t pt-2.5">
            <CommonButton
              size="sm"
              variant="ghost"
              :data-testid="`sites.services.native.${service.id}.open`"
              @click="native.show()"
            >
              <Server class="size-3.5" aria-hidden="true" />
              {{ t('sites.services.native.open') }}
            </CommonButton>
          </div>
        </CommonCard>
        <CommonButton
          v-if="canAddServices(listed)"
          variant="outline"
          class="text-text-2 h-auto min-h-32 rounded-[14px] border-dashed text-sm"
          :disabled-reason="why"
          data-testid="sites.services.add"
          @click="adding = true"
        >
          <Plus class="size-4" aria-hidden="true" />
          {{ t('sites.services.addServices') }}
        </CommonButton>
      </section>
      <p
        v-else-if="ready && listed.source.kind === 'none'"
        class="text-text-2 text-xs"
        data-testid="sites.services.empty"
      >
        {{ t('sites.services.none') }}
      </p>

      <section
        v-if="store.log"
        class="grid gap-1"
        :aria-label="t('sites.services.logsOf', { name: store.log.service })"
      >
        <div class="flex items-center gap-2">
          <h3 class="text-text-3 text-xs font-medium">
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
            variant="secondary"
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

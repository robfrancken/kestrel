<script setup lang="ts">
import type { ConformanceSummary } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatDateTime } from '#app/shared/dates';
import { useShell } from '#app/shell/use-shell';
import { claimsOf, formatSize, isGithubUrl, newestVersion, type DriverRow } from '../composables/catalog';
import ConformanceChip from './ConformanceChip.vue';

// A driver's details (WP 5.2 plan §3.7, §3.9): what the listing says, as text only (it is the registry's, or a file's,
// and hostile until shown otherwise). The only links are the listing's GitHub pages, opened through main.
const props = defineProps<{ row: DriverRow }>();
const shell = useShell();
const { t } = useI18n();

const base = computed(() => `plugins.details.${props.row.id}`);
const listing = computed(() => props.row.listing);
const publisher = computed(() => props.row.installed?.publisher ?? listing.value?.publisher ?? null);
const claims = computed(() => claimsOf(props.row));
/** The installed version's listing, else the newest: its archive is this computer's. */
const current = computed(
  () =>
    listing.value?.versions.find((v) => v.version === props.row.installed?.version) ??
    newestVersion(props.row),
);
const conformance = computed<ConformanceSummary | null>(() =>
  props.row.installed ? props.row.installed.conformance : (current.value?.conformance ?? null),
);
const opens = computed(() => {
  const c = claims.value;
  if (!c) return [];
  return [
    ...(c.urlSchemes.length > 0
      ? [t('plugins.details.schemes', { schemes: c.urlSchemes.map((s) => `${s}://`).join(', ') })]
      : []),
    ...(c.fileExtensions.length > 0
      ? [t('plugins.details.extensions', { extensions: c.fileExtensions.map((e) => `.${e}`).join(', ') })]
      : []),
  ];
});

function open(url: string): void {
  if (isGithubUrl(url)) void shell.platform.openExternal(url);
}
</script>

<template>
  <div class="bg-surface-1 flex flex-col gap-3 rounded-md p-3 text-sm" :data-testid="base">
    <section class="flex flex-col gap-1">
      <h5 class="text-text-2 text-xs font-medium">{{ t('plugins.details.description') }}</h5>
      <p class="whitespace-pre-wrap" translate="no">
        {{ listing?.description ?? t('plugins.details.noDescription') }}
      </p>
    </section>

    <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
      <template v-if="publisher">
        <dt class="text-text-2">{{ t('plugins.details.publisher') }}</dt>
        <dd>
          <CommonButton
            variant="link"
            class="h-auto p-0"
            translate="no"
            :data-testid="`${base}.publisher`"
            @click="open(publisher.url)"
            >{{
              t('plugins.details.publisherLine', { name: publisher.name, github: publisher.github })
            }}</CommonButton
          >
        </dd>
      </template>
      <template v-if="listing">
        <dt class="text-text-2">{{ t('plugins.details.repository') }}</dt>
        <dd>
          <CommonButton
            variant="link"
            class="h-auto p-0 break-all"
            translate="no"
            :data-testid="`${base}.repository`"
            @click="open(listing.repository)"
            >{{ listing.repository }}</CommonButton
          >
        </dd>
        <dt class="text-text-2">{{ t('plugins.details.license') }}</dt>
        <dd translate="no">{{ listing.license }}</dd>
      </template>
      <template v-if="claims">
        <dt class="text-text-2">{{ t('plugins.details.engines') }}</dt>
        <dd translate="no">
          {{ claims.engines.map((e) => `${e.displayName} (${e.engine})`).join(', ') }}
        </dd>
        <dt class="text-text-2">{{ t('plugins.details.opens') }}</dt>
        <dd translate="no">{{ opens.length > 0 ? opens.join('; ') : t('plugins.details.opensNothing') }}</dd>
        <dt class="text-text-2">{{ t('plugins.details.reads') }}</dt>
        <dd>
          {{
            claims.features.length > 0
              ? claims.features.map((f) => t(`plugins.features.${f}`)).join(', ')
              : t('plugins.details.readsNothing')
          }}
        </dd>
      </template>
      <template v-if="current?.archive">
        <dt class="text-text-2">{{ t('plugins.details.archive') }}</dt>
        <dd class="break-all" translate="no">
          {{
            t('plugins.details.archiveLine', {
              size: formatSize(current.archive.size),
              sha256: current.archive.sha256,
            })
          }}
        </dd>
      </template>
      <template v-else-if="row.installed">
        <dt class="text-text-2">{{ t('plugins.details.archive') }}</dt>
        <dd class="break-all" translate="no">
          {{ t('plugins.details.installedSha', { sha256: row.installed.archiveSha256 }) }}
        </dd>
      </template>
    </dl>

    <section v-if="listing" class="flex flex-col gap-1">
      <h5 class="text-text-2 text-xs font-medium">{{ t('plugins.details.versions') }}</h5>
      <ul class="flex flex-col gap-2">
        <li
          v-for="version in listing.versions"
          :key="version.version"
          class="flex flex-col gap-0.5"
          :data-testid="`${base}.version.${version.version}`"
        >
          <span class="flex flex-wrap items-center gap-2">
            <span translate="no">{{
              t('plugins.details.versionLine', {
                version: version.version,
                date: formatDateTime(version.publishedAt),
                protocol: version.protocol,
              })
            }}</span>
            <ConformanceChip :summary="version.conformance" />
          </span>
          <span class="text-text-2 text-xs" translate="no">{{
            t('plugins.details.platforms', { platforms: version.platforms.join(', ') })
          }}</span>
          <span class="text-text-2 text-xs">{{
            version.installable.ok ? t('plugins.details.installable') : version.installable.message
          }}</span>
        </li>
      </ul>
    </section>

    <section v-if="conformance" class="flex flex-col gap-1">
      <h5 class="text-text-2 text-xs font-medium">{{ t('plugins.details.conformance') }}</h5>
      <p class="text-text-2 text-xs" translate="no">
        {{
          t('plugins.conformance.suite', {
            suite: conformance.suite,
            date: formatDateTime(conformance.ranAt),
            platform: conformance.platform,
          })
        }}
      </p>
      <div
        v-for="(result, engine) in conformance.engines"
        :key="engine"
        class="flex flex-col gap-0.5"
        translate="no"
      >
        <span class="font-medium">{{ engine }}</span>
        <span v-if="result.passed.length > 0">{{
          t('plugins.conformance.passedGroups', { groups: result.passed.join(', ') })
        }}</span>
        <span v-for="skip in result.skipped" :key="`s-${skip.group}`">{{
          t('plugins.conformance.skipped', { group: skip.group, reason: skip.reason })
        }}</span>
        <span v-for="(fail, i) in result.failed" :key="`f-${i}`" class="text-danger">{{
          t('plugins.conformance.failedTest', { group: fail.group, test: fail.test })
        }}</span>
      </div>
    </section>
  </div>
</template>

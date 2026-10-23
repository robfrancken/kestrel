<script setup lang="ts">
import { CommonSpinner } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { canChange, facts, sizeOf, uptimeOf } from '../composables/view';
import { useServerPageStore } from '../stores/page';

// The Server's Overview (DEPLOY-21, plan §3.3, design §3.13 "The probe"): what the read-only probe found, in words. The
// access row says whether {applet.deploy} can change the Server, and what to add when it can't. The probe's text is
// the Server's own: shown as text.
const { t } = useI18n();
const page = useServerPageStore();
const probe = computed(() => page.probe);

const unit = (value: number, name: string, display: 'short' | 'long'): string =>
  new Intl.NumberFormat(undefined, {
    style: 'unit',
    unit: name,
    unitDisplay: display,
    maximumFractionDigits: 1,
  }).format(value);
const size = (kb: number): string => {
  const { unit: name, value } = sizeOf(kb);
  return unit(value, name, 'short');
};

const rows = computed(() => {
  const found = probe.value;
  if (!found) return [];
  const uptime = uptimeOf(found.uptimeSeconds);
  return [
    { id: 'os', value: found.os?.pretty ?? t('deploy.server.overview.unknownOs') },
    { id: 'uptime', value: unit(uptime.value, uptime.unit, 'long') },
    { id: 'load', value: found.load.map((n) => n.toFixed(2)).join(' · ') },
    {
      id: 'memory',
      value: t('deploy.server.overview.free', {
        free: size(found.memory.availableKb),
        total: size(found.memory.totalKb),
      }),
    },
    {
      id: 'disk',
      value: t('deploy.server.overview.free', {
        free: size(found.disk.freeKb),
        total: size(found.disk.totalKb),
      }),
    },
    { id: 'privilege', value: t(`deploy.server.privilege.${found.privilege}`) },
  ];
});

const php = computed(() =>
  (probe.value?.php ?? []).map((v) =>
    facts(
      t('deploy.server.overview.phpVersion', { version: v.version }),
      t(`deploy.server.fpm.${v.fpm}`),
      v.cliDefault ? t('deploy.server.overview.cliDefault') : null,
    ),
  ),
);
const services = computed(() =>
  (probe.value?.services ?? [])
    .filter((s) => s.installed)
    .map((s) =>
      facts(
        s.version === null ? s.id : `${s.id} ${s.version}`,
        t(s.active ? 'deploy.server.running' : 'deploy.server.stopped'),
      ),
    ),
);
const tools = computed(() => {
  const found = probe.value?.tools;
  if (!found) return [];
  return (['nginx', 'supervisor', 'certbot', 'ufw'] as const).map((tool) =>
    found[tool] === null ? t('deploy.server.overview.notInstalled', { tool }) : `${tool} ${found[tool]}`,
  );
});
</script>

<template>
  <section class="grid content-start gap-4 p-4" data-testid="deploy.server.overview">
    <p
      v-if="!probe && page.probing"
      class="text-text-2 flex items-center gap-2 text-sm"
      role="status"
      data-testid="deploy.server.overview.loading"
    >
      <CommonSpinner class="size-3.5" aria-hidden="true" />
      {{ t('deploy.server.overview.reading') }}
    </p>
    <ErrorBlock v-if="page.probeError" :error="page.probeError" :title="t('deploy.server.overview.failed')" />
    <template v-if="probe">
      <p
        v-if="!probe.supported"
        class="bg-warning-soft text-text rounded-[var(--suite-radius-card)] px-3 py-2 text-sm"
        role="status"
        data-testid="deploy.server.overview.unsupported"
      >
        {{ t('deploy.server.overview.unsupported') }}
      </p>
      <dl class="grid grid-cols-[9rem_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
        <template v-for="row in rows" :key="row.id">
          <dt class="text-text-2">{{ t(`deploy.server.overview.${row.id}Label`) }}</dt>
          <dd class="text-text min-w-0 break-words" :data-testid="`deploy.server.overview.${row.id}`">
            {{ row.value }}
          </dd>
        </template>
        <dt class="text-text-2">{{ t('deploy.server.overview.phpLabel') }}</dt>
        <dd class="text-text" data-testid="deploy.server.overview.php">
          <ul v-if="php.length > 0" class="grid gap-0.5">
            <li v-for="line in php" :key="line">{{ line }}</li>
          </ul>
          <span v-else class="text-text-2">{{ t('deploy.server.overview.noPhp') }}</span>
        </dd>
        <dt class="text-text-2">{{ t('deploy.server.overview.servicesLabel') }}</dt>
        <dd class="text-text" data-testid="deploy.server.overview.services">
          <ul v-if="services.length > 0" class="grid gap-0.5">
            <li v-for="line in services" :key="line">{{ line }}</li>
          </ul>
          <span v-else class="text-text-2">{{ t('deploy.server.overview.noServices') }}</span>
        </dd>
        <dt class="text-text-2">{{ t('deploy.server.overview.toolsLabel') }}</dt>
        <dd class="text-text font-mono text-xs" data-testid="deploy.server.overview.tools">
          {{ facts(...tools) }}
        </dd>
      </dl>
      <p
        v-if="!canChange(probe.privilege)"
        class="text-text-2 text-sm"
        data-testid="deploy.server.overview.sudoHint"
      >
        {{ t('deploy.server.sudoHint', { user: page.server?.user ?? '' }) }}
      </p>
    </template>
  </section>
</template>

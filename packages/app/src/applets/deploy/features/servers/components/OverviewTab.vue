<script setup lang="ts">
import {
  CircleMinus,
  Cpu,
  Database,
  Globe,
  Lock,
  RotateCw,
  Shield,
  Sparkles,
  type LucideIcon,
} from '@lucide/vue';
import type { CommonStatusTone } from '@suite/ui-kit';
import {
  CommonBadge,
  CommonButton,
  CommonCard,
  CommonChip,
  CommonIconTile,
  CommonSpinner,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { servers } from '../composables/context';
import { hasProfile } from '../composables/provision';
import { accessHint, canChange, sizeOf, unitText, uptimeOf } from '../composables/view';
import { useServerPageStore } from '../stores/page';

// The Server's Overview (DEPLOY-21, plan §3.3, design §3.13 "The probe"; UI design pass v2, board OrbServer): what the
// read-only probe found, shown first. "What runs here" is a card per PHP version, service and tool, each with its icon
// tile, its state as a badge and chips; then what the Server serves (each linked environment, its path, Open) and how {applet.deploy}
// set it up (Provision this server, or Provision again, which open the Provision tab: nothing is checked or planned
// until it shows); then the machine's facts. The access row says whether {applet.deploy} can change the Server, and
// what to add when it can't; without root or passwordless sudo it names another saved record of the same machine to
// use instead, when there is one (deploy Phase 3 plan §3.6). The probe's text is the Server's own: shown as text.
const { t } = useI18n();
const page = useServerPageStore();
const probe = computed(() => page.probe);
const via = computed(() => page.peers[0] ?? null);
const changeable = computed(
  () => probe.value !== null && probe.value.supported && canChange(probe.value.privilege),
);
const provisioned = computed(() => page.state !== null && hasProfile(page.state));
const offerProvision = computed(() => changeable.value && page.state !== null && !provisioned.value);

interface Card {
  id: string;
  title: string;
  icon: LucideIcon;
  tile: CommonStatusTone;
  tone: CommonStatusTone;
  state: string;
  chips: string[];
}

const FPM_TONE = { active: 'success', inactive: 'warning', missing: 'neutral' } as const;
const phpCards = computed((): Card[] =>
  (probe.value?.php ?? []).map((v) => ({
    id: `php-${v.version}`,
    title: t('deploy.server.overview.phpVersion', { version: v.version }),
    icon: Cpu,
    tile: 'info' as const,
    tone: FPM_TONE[v.fpm],
    state: t(`deploy.server.fpm.${v.fpm}`),
    chips: v.cliDefault ? [t('deploy.server.overview.cliDefault')] : [],
  })),
);
const serviceCards = computed((): Card[] =>
  (probe.value?.services ?? [])
    .filter((s) => s.installed)
    .map((s) => ({
      id: s.id,
      title: s.version === null ? s.id : `${s.id} ${s.version}`,
      icon: Database,
      tile: s.active ? 'success' : 'warning',
      tone: s.active ? 'success' : 'warning',
      state: t(s.active ? 'deploy.server.overview.running' : 'deploy.server.overview.stopped'),
      chips: [],
    })),
);
const TOOLS = ['nginx', 'supervisor', 'ufw', 'certbot'] as const;
const TOOL_ICONS: Record<(typeof TOOLS)[number], { icon: LucideIcon; tile: CommonStatusTone }> = {
  nginx: { icon: Globe, tile: 'success' },
  supervisor: { icon: RotateCw, tile: 'neutral' },
  ufw: { icon: Shield, tile: 'info' },
  certbot: { icon: Lock, tile: 'success' },
};
const toolCards = computed((): Card[] => {
  const found = probe.value?.tools;
  if (!found) return [];
  return TOOLS.map((tool) => ({
    id: tool,
    title: t(`deploy.server.overview.tool.${tool}`),
    ...TOOL_ICONS[tool],
    tone: found[tool] === null ? 'neutral' : 'success',
    state: t(found[tool] === null ? 'deploy.server.overview.absent' : 'deploy.server.overview.installed'),
    chips: found[tool] === null ? [] : [`${tool} ${found[tool]}`],
  }));
});

/** The linked environments, each with its project file's path. */
const serves = computed(() =>
  (page.state?.environments ?? []).map((env) => ({
    env,
    path: page.settingsOf(env)?.path ?? null,
  })),
);
const openTarget = (env: { projectId: string; environmentKey: string }): void =>
  void servers()
    .commands.execute('deploy.openTarget', { projectId: env.projectId, environmentKey: env.environmentKey })
    .catch(() => undefined);

const size = (kb: number): string => {
  const { unit, value } = sizeOf(kb);
  return unitText(value, unit);
};

const rows = computed(() => {
  const found = probe.value;
  if (!found) return [];
  const uptime = uptimeOf(found.uptimeSeconds);
  return [
    { id: 'os', value: found.os?.pretty ?? t('deploy.server.overview.unknownOs') },
    { id: 'uptime', value: unitText(uptime.value, uptime.unit, 'long') },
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
</script>

<template>
  <section class="grid content-start gap-6 p-4" data-testid="deploy.server.overview">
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

      <section class="grid gap-3" aria-labelledby="deploy-server-runs">
        <h3 id="deploy-server-runs" class="text-text text-sm font-semibold">
          {{ t('deploy.server.overview.runsHere') }}
        </h3>
        <div class="grid gap-3 sm:grid-cols-2">
          <div
            v-for="group in [
              { id: 'php', cards: phpCards, none: 'noPhp' },
              { id: 'services', cards: serviceCards, none: 'noServices' },
              { id: 'tools', cards: toolCards, none: null },
            ]"
            :key="group.id"
            class="contents"
            :data-testid="`deploy.server.overview.${group.id}`"
          >
            <CommonCard
              v-for="card in group.cards"
              :key="card.id"
              class="gap-2.5 px-4 py-3.5"
              :data-testid="`deploy.server.overview.card.${card.id}`"
            >
              <div class="flex items-center gap-3">
                <CommonIconTile :size="36" :tone="card.tile"
                  ><component :is="card.icon" aria-hidden="true"
                /></CommonIconTile>
                <span class="text-text min-w-0 flex-1 truncate font-semibold">{{ card.title }}</span>
                <CommonBadge :tone="card.tone" class="shrink-0">{{ card.state }}</CommonBadge>
              </div>
              <div v-if="card.chips.length > 0" class="flex flex-wrap gap-1.5">
                <CommonChip v-for="chip in card.chips" :key="chip" mono>{{ chip }}</CommonChip>
              </div>
            </CommonCard>
            <p v-if="group.cards.length === 0 && group.none" class="text-text-3 self-center text-sm">
              {{ t(`deploy.server.overview.${group.none}`) }}
            </p>
          </div>
        </div>
      </section>

      <div class="grid gap-3 sm:grid-cols-2">
        <CommonCard class="gap-3 px-4 py-3.5" data-testid="deploy.server.overview.serves">
          <h3 class="text-text text-sm font-semibold">{{ t('deploy.server.overview.serves') }}</h3>
          <p v-if="serves.length === 0" class="text-text-3 text-sm">
            {{ t('deploy.server.noEnvironments') }}
          </p>
          <div
            v-for="{ env, path } in serves"
            :key="`${env.projectId}/${env.environmentKey}`"
            class="flex items-center gap-3"
          >
            <CommonIconTile :size="36" tone="warning"><CircleMinus aria-hidden="true" /></CommonIconTile>
            <span class="grid min-w-0 flex-1 justify-items-start gap-1">
              <span class="text-text truncate font-medium">{{ t('deploy.server.environment', env) }}</span>
              <CommonChip v-if="path" mono>{{ path }}</CommonChip>
            </span>
            <CommonButton
              size="sm"
              variant="ghost"
              :data-testid="`deploy.server.overview.open.${env.environmentKey}`"
              @click="openTarget(env)"
              >{{ t('deploy.server.overview.open') }}</CommonButton
            >
          </div>
        </CommonCard>
        <CommonCard class="gap-3 px-4 py-3.5" data-testid="deploy.server.overview.setUp">
          <div class="flex items-center gap-3">
            <CommonIconTile :size="36" applet="deploy"><Sparkles aria-hidden="true" /></CommonIconTile>
            <h3 class="text-text text-sm font-semibold">{{ t('deploy.server.overview.setUp') }}</h3>
          </div>
          <p class="text-text-2 text-sm">
            {{
              t(provisioned ? 'deploy.server.overview.provisioned' : 'deploy.server.overview.provisionText')
            }}
          </p>
          <CommonButton
            v-if="offerProvision"
            size="sm"
            class="justify-self-start"
            data-testid="deploy.server.overview.provision"
            @click="page.tab = 'provision'"
            >{{ t('deploy.server.overview.provision') }}</CommonButton
          >
          <CommonButton
            v-else-if="provisioned && changeable"
            size="sm"
            variant="outline"
            class="justify-self-start"
            data-testid="deploy.server.overview.provisionAgain"
            @click="page.tab = 'provision'"
          >
            <RotateCw class="size-3.5" aria-hidden="true" />
            {{ t('deploy.server.overview.provisionAgain') }}
          </CommonButton>
        </CommonCard>
      </div>

      <section class="grid gap-3" aria-labelledby="deploy-server-machine">
        <h3 id="deploy-server-machine" class="text-text text-sm font-semibold">
          {{ t('deploy.server.overview.machine') }}
        </h3>
        <CommonCard class="px-4 py-3.5">
          <dl class="grid grid-cols-[9rem_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
            <template v-for="row in rows" :key="row.id">
              <dt class="text-text-2">{{ t(`deploy.server.overview.${row.id}Label`) }}</dt>
              <dd class="text-text min-w-0 break-words" :data-testid="`deploy.server.overview.${row.id}`">
                {{ row.value }}
              </dd>
            </template>
          </dl>
        </CommonCard>
      </section>
      <p
        v-if="!canChange(probe.privilege)"
        class="text-text-2 text-sm"
        :data-testid="via ? 'deploy.server.overview.sameMachine' : 'deploy.server.overview.sudoHint'"
      >
        {{ accessHint(t, page.server?.user ?? '', via) }}
      </p>
    </template>
  </section>
</template>

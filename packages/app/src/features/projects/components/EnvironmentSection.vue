<script setup lang="ts">
import {
  handoffSpec,
  type EffectiveSafetyPolicy,
  type Project,
  type ProjectEnvironment,
  type ResolvedLink,
} from '@suite/contracts';
import {
  CommonBadge,
  CommonButton,
  CommonCard,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuSeparator,
  CommonDropdownMenuTrigger,
  CommonIconTile,
  type CommonStatusTone,
} from '@suite/ui-kit';
import {
  Code,
  Database,
  Globe,
  Link2,
  Lock,
  MoreHorizontal,
  Server,
  ShieldAlert,
  ShieldCheck,
} from '@lucide/vue';
import { computed, shallowRef, watch, type Component } from 'vue';
import { useI18n } from 'vue-i18n';

import { useSettingsStore } from '#app/shell/stores/settings';
import type { HandoffArgs } from '#app/shell/types';
import { useShell } from '#app/shell/use-shell';
import { attempt } from '../composables/actions';
import { rowLabel, rowNone, rowOrder } from '../composables/labels';
import { useLinkChoices } from '../composables/link-choices';
import { leaveProjects } from '../composables/page';
import { protectionLevel, protectionSentence, type ProtectionLevel } from '../composables/protection';
import { useProjectsStore } from '../stores/projects';
import { useProjectsUiStore } from '../stores/ui';
import LinkOneMenu from './LinkOneMenu.vue';
import LinkPicker from './LinkPicker.vue';

// One environment on the Project page (suite integration §5.3; board ProjPage v2): a card with a bar in its colour, its
// name, its protection as a badge (Runs freely, Asks first, Read-only; the sentence in its tooltip), then its links as
// rows (Database, Site, Server…), each with a tile and Open, and a row with Link one for a kind nothing is linked to
// yet. The environment's hand-offs (New scratchpad, Deploy…), Link existing… and Create new… sit in its ··· menu; a
// link's other hand-offs and Unlink in the row's. Fetched again on every change.
const props = defineProps<{ project: Project; environment: ProjectEnvironment }>();
const ctx = useShell();
const { t, locale } = useI18n();
const store = useProjectsStore();
const settings = useSettingsStore();
const ui = useProjectsUiStore();
const links = shallowRef<ResolvedLink[]>([]);
const policy = shallowRef<EffectiveSafetyPolicy | null>(null);

watch(
  () =>
    [props.project.id, props.environment.key, store.revision, settings.settings['safety.ladder']] as const,
  async ([projectId, environmentKey]) => {
    const found = await attempt(ctx, 'projects.error.load', () =>
      Promise.all([
        ctx.core.projects.resolve({ projectId, environmentKey }),
        ctx.core.safety.effectivePolicy({ projectId, environmentKey }),
      ]),
    );
    if (!found) return;
    links.value = found[0].links;
    policy.value = found[1];
  },
  { immediate: true },
);

const protection = computed(() => (policy.value ? protectionSentence(policy.value, t, locale.value) : ''));
const level = computed(() => (policy.value ? protectionLevel(policy.value) : null));
const LEVEL: Record<ProtectionLevel, { icon: Component; tone: CommonStatusTone }> = {
  free: { icon: ShieldCheck, tone: 'success' },
  asks: { icon: ShieldAlert, tone: 'warning' },
  readOnly: { icon: Lock, tone: 'danger' },
};
/** A row's tile: its kind's icon, in its applet's accent. */
const TILE: Record<string, Component> = {
  'database.connection': Database,
  'sites.site': Globe,
  'shared.server': Server,
  'code.scratchpad': Code,
};
const tileOf = (row: Row): Component => TILE[`${row.applet}.${row.kind}`] ?? Link2;

const { kinds } = useLinkChoices(
  () => props.project,
  () => props.environment,
  () => links.value,
);

interface Row {
  id: string;
  applet: string;
  kind: string;
  link: ResolvedLink | null;
}

/** Every link, then an empty row per linkable kind with nothing linked, in board order (a stable sort). */
const rows = computed((): Row[] => {
  const linked: Row[] = links.value.map((link) => ({
    id: `${link.kind}:${link.targetId}`,
    applet: link.applet,
    kind: link.kind,
    link,
  }));
  const empty: Row[] = kinds
    .filter((kind) => !links.value.some((l) => l.applet === kind.applet && l.kind === kind.kind))
    .map((kind) => ({
      id: `none:${kind.applet}.${kind.kind}`,
      applet: kind.applet,
      kind: kind.kind,
      link: null,
    }));
  return [...linked, ...empty].sort((a, b) => rowOrder(a.applet, a.kind) - rowOrder(b.applet, b.kind));
});

const args = (link: ResolvedLink): HandoffArgs => ({
  projectId: props.project.id,
  environmentKey: props.environment.key,
  targetId: link.targetId,
  payload: {},
});
const handoffs = (link: ResolvedLink) => ctx.commands.handoffsFor({ applet: link.applet, kind: link.kind });
const isServer = (link: ResolvedLink): boolean => link.applet === 'shared' && link.kind === 'server';
/** The hand-offs after Open, which runs a link's first one (a Server's Open edits it instead). */
const moreHandoffs = (link: ResolvedLink) => handoffs(link).slice(isServer(link) ? 0 : 1);

function open(link: ResolvedLink): void {
  if (isServer(link)) {
    ui.serverForm = { serverId: link.targetId, linkTo: null };
    return;
  }
  const first = handoffs(link)[0];
  if (first) run(first.id, link);
}

function run(commandId: string, link: ResolvedLink): void {
  leaveProjects(ctx.pages);
  void ctx.commands.execute(commandId, args(link)).catch(() => undefined);
}

// Hand-offs for the whole environment (the timeline, later applets' parity checks), and Copy link for any hand-off on
// the link allowlist that opens with no payload (suite principles §5.2).
const environmentHandoffs = computed(() => ctx.commands.handoffsFor('environment'));
const envelope = (): HandoffArgs => ({
  projectId: props.project.id,
  environmentKey: props.environment.key,
  payload: {},
});
const copyable = (commandId: string): boolean => {
  const spec = handoffSpec(commandId);
  return spec !== null && spec.link && spec.payload.safeParse({}).success;
};
const copyLink = (commandId: string, args: HandoffArgs): Promise<unknown> =>
  attempt(ctx, 'projects.error.copyLink', () => ctx.links.copy(commandId, args));

function runForEnvironment(commandId: string): void {
  leaveProjects(ctx.pages);
  void ctx.commands.execute(commandId, envelope()).catch(() => undefined);
}

const unlink = (link: ResolvedLink): Promise<unknown> =>
  attempt(ctx, 'projects.error.unlink', () =>
    ctx.core.projects.unlink({
      projectId: props.project.id,
      environmentKey: props.environment.key,
      applet: link.applet,
      kind: link.kind,
      targetId: link.targetId,
    }),
  );

const headingId = computed(() => `projects-environment-${props.environment.key}`);
</script>

<template>
  <section
    class="flex min-w-0"
    :aria-labelledby="headingId"
    :data-testid="`projects.overview.environment.${environment.key}`"
  >
    <CommonCard class="min-w-0 flex-1 gap-0 overflow-hidden py-0">
      <div class="h-1 shrink-0" :style="{ background: `var(--env-${environment.tag})` }" aria-hidden="true" />
      <div class="flex flex-col gap-3 p-4">
        <header class="flex items-center gap-2">
          <h2 :id="headingId" class="m-0 min-w-0 flex-1 truncate text-sm font-semibold" translate="no">
            {{ environment.name }}
          </h2>
          <CommonDropdownMenu>
            <CommonDropdownMenuTrigger as-child>
              <CommonButton
                variant="ghost"
                size="icon-xs"
                :aria-label="t('projects.page.more', { name: environment.name })"
                :data-testid="`projects.overview.environment.${environment.key}.more`"
              >
                <MoreHorizontal aria-hidden="true" />
              </CommonButton>
            </CommonDropdownMenuTrigger>
            <CommonDropdownMenuContent align="end">
              <template v-for="command in environmentHandoffs" :key="command.id">
                <CommonDropdownMenuItem
                  :data-testid="`projects.overview.envHandoff.${command.id}.${environment.key}`"
                  @select="runForEnvironment(command.id)"
                  >{{ t(command.title) }}</CommonDropdownMenuItem
                >
                <CommonDropdownMenuItem
                  v-if="copyable(command.id)"
                  :data-testid="`projects.overview.copyLink.${command.id}.${environment.key}`"
                  @select="copyLink(command.id, envelope())"
                  >{{ t('projects.overview.copyLink', { name: t(command.title) }) }}</CommonDropdownMenuItem
                >
              </template>
              <CommonDropdownMenuSeparator v-if="environmentHandoffs.length > 0" />
              <LinkPicker :project="project" :environment="environment" :linked="links" />
            </CommonDropdownMenuContent>
          </CommonDropdownMenu>
        </header>
        <CommonBadge
          v-if="level"
          :tone="LEVEL[level].tone"
          :dot="false"
          class="self-start"
          :title="protection"
          :data-testid="`projects.overview.protection.${environment.key}`"
        >
          <component :is="LEVEL[level].icon" aria-hidden="true" />{{
            t(`projects.protection.level.${level}`)
          }}
          <span class="sr-only">{{ protection }}</span>
        </CommonBadge>
        <ul role="list" class="m-0 flex list-none flex-col gap-1 p-0">
          <li
            v-for="row in rows"
            :key="row.id"
            class="flex min-h-11 items-center gap-2.5"
            :data-testid="
              row.link
                ? `projects.overview.link.${row.applet}.${row.kind}.${row.link.targetId}`
                : `projects.overview.none.${environment.key}.${row.applet}.${row.kind}`
            "
          >
            <CommonIconTile :applet="row.link ? row.applet : undefined" :size="30">
              <component :is="tileOf(row)" aria-hidden="true" />
            </CommonIconTile>
            <template v-if="row.link">
              <span class="min-w-0 flex-1">
                <span class="text-text block truncate font-medium" :title="row.link.name" translate="no">{{
                  row.link.name
                }}</span>
                <span class="text-text-3 block text-xs">{{ rowLabel(row.applet, row.kind, t) }}</span>
              </span>
              <CommonButton
                v-if="isServer(row.link) || handoffs(row.link).length > 0"
                variant="outline"
                size="xs"
                :data-testid="`projects.overview.open.${row.link.targetId}`"
                @click="open(row.link)"
                >{{ t('projects.overview.open') }}</CommonButton
              >
              <CommonDropdownMenu>
                <CommonDropdownMenuTrigger as-child>
                  <CommonButton
                    variant="ghost"
                    size="icon-xs"
                    :aria-label="t('projects.page.more', { name: row.link.name })"
                    :data-testid="`projects.overview.link.${row.applet}.${row.kind}.${row.link.targetId}.more`"
                  >
                    <MoreHorizontal aria-hidden="true" />
                  </CommonButton>
                </CommonDropdownMenuTrigger>
                <CommonDropdownMenuContent align="end">
                  <CommonDropdownMenuItem
                    v-for="command in moreHandoffs(row.link)"
                    :key="command.id"
                    :data-testid="`projects.overview.handoff.${command.id}.${row.link.targetId}`"
                    @select="run(command.id, row.link)"
                    >{{ t(command.title) }}</CommonDropdownMenuItem
                  >
                  <template v-for="command in handoffs(row.link)" :key="`copy:${command.id}`">
                    <CommonDropdownMenuItem
                      v-if="copyable(command.id)"
                      :data-testid="`projects.overview.copyLink.${command.id}.${row.link.targetId}`"
                      @select="copyLink(command.id, args(row.link))"
                      >{{
                        t('projects.overview.copyLink', { name: t(command.title) })
                      }}</CommonDropdownMenuItem
                    >
                  </template>
                  <CommonDropdownMenuSeparator v-if="handoffs(row.link).length > 0" />
                  <CommonDropdownMenuItem
                    :data-testid="`projects.overview.unlink.${row.link.targetId}`"
                    @select="unlink(row.link)"
                    >{{ t('projects.overview.unlink', { name: row.link.name }) }}</CommonDropdownMenuItem
                  >
                </CommonDropdownMenuContent>
              </CommonDropdownMenu>
            </template>
            <template v-else>
              <span class="text-text-3 min-w-0 flex-1 truncate">{{ rowNone(row.applet, row.kind, t) }}</span>
              <LinkOneMenu
                :project="project"
                :environment="environment"
                :linked="links"
                :applet="row.applet"
                :kind="row.kind"
              />
              <!-- Where a link's ··· sits, so Link one lines up with Open. -->
              <span class="size-6 shrink-0" aria-hidden="true" />
            </template>
          </li>
        </ul>
      </div>
    </CommonCard>
  </section>
</template>

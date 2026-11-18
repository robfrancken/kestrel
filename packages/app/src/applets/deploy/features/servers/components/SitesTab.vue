<script setup lang="ts">
import { CommonButton, CommonInput, CommonLabel } from '@suite/ui-kit';
import { computed, reactive } from 'vue';
import { useI18n } from 'vue-i18n';

import { useChangesOff } from '../composables/changes-off';
import { servers } from '../composables/context';
import { facts, LETS_ENCRYPT_TERMS, type SectionRow } from '../composables/view';
import { useChangesStore } from '../stores/changes';
import { useServerPageStore } from '../stores/page';
import EnvironmentCard from './EnvironmentCard.vue';
import ManagedFiles from './ManagedFiles.vue';
import ServerSection from './ServerSection.vue';

// The Server's sites (plan §3.4 "Site", DEPLOY-24 and DEPLOY-25): for each linked environment, its project file's site
// read-only, what the Server holds, its nginx and PHP-FPM files with their drift, and Review changes, Remove and the
// certificate. {brand} never holds a private key: certbot runs on the Server. The Let's Encrypt email is optional,
// stays in this field only until Review changes sends it, and is never stored. Issue says that it accepts Let's
// Encrypt's Subscriber Agreement (certbot's --agree-tos) and links it, opened through the shell. Removing the
// certificate asks first: the site serves plain HTTP until a new one is issued (UI clarity audit 40). Sites no linked
// environment owns are listed after, read-only.
const { t } = useI18n();
const page = useServerPageStore();
const changes = useChangesStore();
const changesOff = useChangesOff();
/** Each environment's email field, by card key: this component's state, never a store's. */
const emails = reactive<Record<string, string>>({});

const day = (iso: string): string => new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });

const cards = computed(() =>
  (page.state?.environments ?? []).map((env) => {
    const target = { projectId: env.projectId, environmentKey: env.environmentKey };
    const live =
      page.state?.sites.find(
        (s) =>
          s.environment?.projectId === env.projectId && s.environment.environmentKey === env.environmentKey,
      ) ?? null;
    const site = page.settingsOf(env)?.site ?? null;
    return {
      env,
      target,
      key: `${env.projectId}/${env.environmentKey}`,
      site,
      php: site?.php ?? page.recipes.get(env.projectId)?.recipe.php ?? null,
      live,
      certificate: live ? (page.state?.certificates?.find((c) => c.name === live.name) ?? null) : null,
    };
  }),
);
type Card = (typeof cards.value)[number];

const liveText = (card: Card): string =>
  card.live
    ? facts(
        t(card.live.enabled ? 'deploy.server.sites.enabled' : 'deploy.server.sites.disabled'),
        card.certificate
          ? t('deploy.server.sites.certificateUntil', { date: day(card.certificate.expiresAt) })
          : t('deploy.server.sites.noTls'),
      )
    : t('deploy.server.sites.notLive');

/** Asks before the certificate goes, naming the site's domains. */
function confirmRemoveCertificate(card: Card): Promise<boolean> {
  const site = facts(...(card.live?.domains ?? [])) || (card.live?.name ?? '');
  return servers().dialogs.confirm({
    title: site
      ? t('deploy.server.sites.removeCertificateConfirm.title', { site })
      : t('deploy.server.sites.removeCertificateConfirm.titleAny'),
    message: t('deploy.server.sites.removeCertificateConfirm.message'),
    confirmLabel: t('deploy.server.sites.removeCertificate'),
    destructive: true,
  });
}

/** Set from the press to the end of the review, so a double click can't queue a second confirm. */
let removing = false;

async function tls(card: Card): Promise<void> {
  if (card.certificate) {
    if (removing || changes.busy) return;
    removing = true;
    try {
      if (await confirmRemoveCertificate(card))
        await changes.reviewHere({ area: 'tls', ...card.target, action: 'remove' });
    } finally {
      removing = false;
    }
    return;
  }
  const email = (emails[card.key] ?? '').trim();
  emails[card.key] = '';
  await changes.reviewHere({
    area: 'tls',
    ...card.target,
    action: 'issue',
    ...(email === '' ? {} : { email }),
  });
}

/** Main opens https pages only, in the user's browser. */
const openTerms = (): void => {
  void servers()
    .platform.openExternal(LETS_ENCRYPT_TERMS)
    .catch(() => undefined);
};

const others = computed((): SectionRow[] =>
  (page.state?.sites ?? [])
    .filter((s) => !cards.value.some((card) => card.live?.name === s.name))
    .map((s) => ({
      key: s.name,
      title: facts(...s.domains) || s.name,
      details: [
        { text: s.root, code: true },
        {
          text: facts(
            s.php === null ? null : t('deploy.server.overview.phpVersion', { version: s.php }),
            t(s.tls ? 'deploy.server.sites.tls' : 'deploy.server.sites.noTls'),
            t(s.enabled ? 'deploy.server.sites.enabled' : 'deploy.server.sites.disabled'),
          ),
        },
      ],
    })),
);
</script>

<template>
  <ServerSection section="sites" :rows="others">
    <p v-if="cards.length === 0" class="text-text-2 text-sm" data-testid="deploy.server.sites.empty">
      {{ t('deploy.server.noEnvironments') }}
    </p>
    <EnvironmentCard v-for="card in cards" :key="card.key" section="site" :environment="card.env">
      <dl v-if="card.site" class="grid grid-cols-[9rem_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
        <dt class="text-text-2">{{ t('deploy.server.sites.domains') }}</dt>
        <dd class="text-text break-words">{{ facts(...card.site.domains) }}</dd>
        <dt class="text-text-2">{{ t('deploy.server.overview.phpLabel') }}</dt>
        <dd class="text-text">{{ t('deploy.server.overview.phpVersion', { version: card.php ?? '—' }) }}</dd>
        <dt class="text-text-2">{{ t('deploy.server.sites.certificate') }}</dt>
        <dd class="text-text">{{ t(`deploy.server.sites.tlsSetting.${card.site.tls}`) }}</dd>
        <dt class="text-text-2">{{ t('deploy.server.sites.uploads') }}</dt>
        <dd class="text-text font-mono text-xs">{{ card.site.clientMaxBodySize }}</dd>
      </dl>
      <p v-else class="text-text-2 text-sm">{{ t('deploy.server.sites.noSite') }}</p>
      <p class="text-text-2 text-xs" :data-testid="`deploy.server.site.${card.env.environmentKey}.live`">
        {{ liveText(card) }}
      </p>
      <ManagedFiles :areas="['site']" :environment="card.env" />
      <template v-if="card.site" #actions>
        <CommonButton
          size="sm"
          :disabled-reason="changesOff"
          :data-testid="`deploy.server.site.${card.env.environmentKey}.apply`"
          @click="changes.reviewHere({ area: 'site', ...card.target, action: 'apply' })"
          >{{ t('deploy.server.review') }}</CommonButton
        >
        <CommonButton
          v-if="card.live"
          size="sm"
          variant="outline"
          :disabled-reason="changesOff"
          :data-testid="`deploy.server.site.${card.env.environmentKey}.remove`"
          @click="changes.reviewHere({ area: 'site', ...card.target, action: 'remove' })"
          >{{ t('deploy.server.sites.remove') }}</CommonButton
        >
        <template v-if="card.certificate || card.site.tls === 'letsencrypt'">
          <span v-if="!card.certificate" class="flex items-center gap-1.5">
            <CommonLabel :for="`deploy-email-${card.key}`" class="text-text-2 text-xs">{{
              t('deploy.server.sites.email')
            }}</CommonLabel>
            <CommonInput
              :id="`deploy-email-${card.key}`"
              v-model="emails[card.key]"
              type="email"
              autocomplete="off"
              class="h-8 w-56 text-xs"
              :placeholder="t('deploy.server.sites.emailOptional')"
              :data-testid="`deploy.server.site.${card.env.environmentKey}.email`"
            />
          </span>
          <CommonButton
            size="sm"
            variant="outline"
            :disabled-reason="changesOff"
            :data-testid="`deploy.server.site.${card.env.environmentKey}.tls`"
            @click="tls(card)"
            >{{
              t(
                card.certificate
                  ? 'deploy.server.sites.removeCertificate'
                  : 'deploy.server.sites.issueCertificate',
              )
            }}</CommonButton
          >
          <p
            v-if="!card.certificate"
            class="text-text-2 flex basis-full flex-wrap items-center gap-x-1.5 text-xs"
            :data-testid="`deploy.server.site.${card.env.environmentKey}.terms`"
          >
            {{ t('deploy.server.sites.terms') }}
            <CommonButton
              variant="link"
              size="sm"
              class="h-auto p-0 text-xs"
              :data-testid="`deploy.server.site.${card.env.environmentKey}.terms.open`"
              @click="openTerms"
              >{{ t('deploy.server.sites.termsOpen') }}</CommonButton
            >
          </p>
        </template>
      </template>
    </EnvironmentCard>
    <ManagedFiles :areas="['site', 'tls']" :environment="null" />
    <h3 v-if="others.length > 0" class="text-text-2 pt-2 text-xs font-medium">
      {{ t('deploy.server.sites.others') }}
    </h3>
  </ServerSection>
</template>

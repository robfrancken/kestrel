<script setup lang="ts">
import { brand } from '@suite/brand';
import { HEARTBEAT_EVERY_MINUTES, type ServerHeartbeat } from '@suite/contracts';
import {
  CommonButton,
  CommonInput,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonSwitch,
} from '@suite/ui-kit';
import { computed, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import {
  blankHeartbeat,
  draftOfHeartbeat,
  heartbeatRequest,
  type HeartbeatField,
} from '../composables/heartbeats';
import { useChangesOff } from '../composables/changes-off';
import { useChangesStore } from '../stores/changes';
import { useHeartbeatsStore } from '../stores/heartbeats';

// Add, edit or Replace the URL of a heartbeat (deploy Phase 4 plan §3.5, PR 9; DEPLOY-42). Each value is read with the
// contract's own schemas and a bad one is refused on its field, once it was changed or Review was pressed. The URL is
// a secret: a password field, sent once to deploy.heartbeats.setUrl and then forgotten, so the form shows `•••• set`
// after it as it does for a heartbeat whose URL the core already holds (Replace types a new one). Review changes plans
// the install, which has no field for the URL, and the change set's sheet shows it before Apply asks at its rung.
const props = defineProps<{
  serverId: string;
  heartbeat: ServerHeartbeat | null;
  /** Opened to type a new URL (Replace). */
  replace: boolean;
  taken: readonly string[];
  /** The Server's backups, which a heartbeat can ping after. */
  backups: readonly string[];
}>();
const emit = defineEmits<{ close: [] }>();
const { t } = useI18n();
const changes = useChangesStore();
const changesOff = useChangesOff();
const store = useHeartbeatsStore();

const draft = ref(props.heartbeat ? draftOfHeartbeat(props.heartbeat) : blankHeartbeat());
const initial = { ...draft.value };
/** Review was pressed: every field says what is wrong with it. */
const reviewed = shallowRef(false);
const replacing = shallowRef(props.replace);
/** The name whose URL this form sent: the core holds it now, and the form no longer does. */
const sent = shallowRef<string | null>(null);
/** Why the core refused the URL. */
const refused = shallowRef<string | null>(null);

const editing = computed(() => (sent.value === null ? props.heartbeat : { slug: sent.value, urlSet: true }));
const urlField = computed(() => sent.value === null && (props.heartbeat?.urlSet !== true || replacing.value));
const result = computed(() => heartbeatRequest(draft.value, props.taken, editing.value));
const problem = (field: HeartbeatField) =>
  'problems' in result.value && (reviewed.value || draft.value[field] !== initial[field])
    ? result.value.problems[field]
    : undefined;
const id = (field: HeartbeatField): string => `deploy-heartbeat-${field}`;
const errorId = (field: HeartbeatField): string | undefined =>
  problem(field) || (field === 'url' && refused.value) ? `${id(field)}-error` : undefined;

const unit = computed(() => `${brand.executableName}-heartbeat-${draft.value.slug.trim() || '…'}`);
const afters = computed(() =>
  [...new Set([...props.backups, ...(props.heartbeat?.after ? [props.heartbeat.after] : [])])].sort(),
);

function onUrl(): void {
  refused.value = null;
}

async function review(): Promise<void> {
  reviewed.value = true;
  const made = result.value;
  if (!('request' in made)) return;
  if (made.url !== null) {
    const error = await store.setUrl({
      serverId: props.serverId,
      slug: made.request.slug,
      secret: made.url,
      onMyNetwork: made.onMyNetwork,
    });
    if (error !== null) {
      refused.value =
        error.code === 'INVALID_INPUT' && !error.hint
          ? t('deploy.server.heartbeats.invalid.url')
          : error.message;
      return;
    }
    // The core holds it now: nothing here keeps it.
    draft.value.url = '';
    sent.value = made.request.slug;
  }
  await changes.reviewHere(made.request);
}

const ROW = 'grid gap-1.5 sm:grid-cols-[9rem_minmax(0,24rem)] sm:items-start sm:gap-4';
</script>

<template>
  <form
    class="border-line grid gap-3 rounded-[var(--suite-radius-card)] border p-3"
    data-testid="deploy.server.heartbeats.form"
    @submit.prevent="review"
  >
    <h3 class="text-text text-sm font-medium">
      {{
        heartbeat === null
          ? t('deploy.server.heartbeats.addTitle')
          : replace
            ? t('deploy.server.heartbeats.replaceTitle', { slug: heartbeat.slug })
            : t('deploy.server.heartbeats.editTitle', { slug: heartbeat.slug })
      }}
    </h3>
    <div :class="ROW">
      <CommonLabel :for="id('slug')" class="sm:pt-2">{{
        t('deploy.server.heartbeats.field.slug')
      }}</CommonLabel>
      <div class="grid gap-1">
        <CommonInput
          :id="id('slug')"
          v-model="draft.slug"
          size="form"
          class="w-full font-mono"
          autocomplete="off"
          spellcheck="false"
          :disabled="heartbeat !== null || sent !== null"
          :aria-invalid="problem('slug') ? true : undefined"
          :aria-describedby="errorId('slug') ?? 'deploy-heartbeat-slug-hint'"
          data-testid="deploy.server.heartbeats.form.slug"
        />
        <p
          v-if="problem('slug')"
          :id="errorId('slug')"
          class="text-danger text-xs"
          role="alert"
          data-testid="deploy.server.heartbeats.form.slug.error"
        >
          {{
            problem('slug') === 'taken'
              ? t('deploy.server.heartbeats.invalid.taken', { slug: draft.slug.trim() })
              : t('deploy.server.heartbeats.invalid.slug')
          }}
        </p>
        <p v-else id="deploy-heartbeat-slug-hint" class="text-text-3 text-xs">
          {{ t('deploy.server.heartbeats.hint.slug', { unit }) }}
        </p>
      </div>
    </div>
    <div :class="ROW">
      <CommonLabel :for="id('url')" class="sm:pt-2">{{
        t('deploy.server.heartbeats.field.url')
      }}</CommonLabel>
      <div v-if="urlField" class="grid gap-1.5">
        <CommonInput
          :id="id('url')"
          v-model="draft.url"
          size="form"
          type="password"
          class="w-full font-mono"
          autocomplete="off"
          spellcheck="false"
          placeholder="https://"
          :aria-invalid="problem('url') || refused ? true : undefined"
          :aria-describedby="errorId('url') ?? 'deploy-heartbeat-url-hint'"
          data-testid="deploy.server.heartbeats.form.url"
          @input="onUrl"
        />
        <p
          v-if="refused || problem('url')"
          :id="errorId('url')"
          class="text-danger text-xs"
          role="alert"
          data-testid="deploy.server.heartbeats.form.url.error"
        >
          {{
            refused ??
            t(`deploy.server.heartbeats.invalid.${problem('url') === 'invalid' ? 'url' : problem('url')}`)
          }}
        </p>
        <p v-else id="deploy-heartbeat-url-hint" class="text-text-3 text-xs">
          {{ t('deploy.server.heartbeats.hint.url') }}
        </p>
        <label class="flex items-center gap-2 text-xs">
          <CommonSwitch v-model="draft.onMyNetwork" data-testid="deploy.server.heartbeats.form.onMyNetwork" />
          {{ t('deploy.server.heartbeats.field.onMyNetwork') }}
        </label>
      </div>
      <div v-else class="flex flex-wrap items-center gap-2">
        <span class="text-text-2 font-mono text-sm" data-testid="deploy.server.heartbeats.form.urlSet">{{
          heartbeat?.host && sent === null
            ? t('deploy.server.heartbeats.urlSet', { host: heartbeat.host })
            : t('deploy.server.heartbeats.urlSetNoHost')
        }}</span>
        <CommonButton
          v-if="sent === null"
          type="button"
          size="sm"
          variant="outline"
          data-testid="deploy.server.heartbeats.form.replace"
          @click="replacing = true"
          >{{ t('deploy.server.heartbeats.replace') }}</CommonButton
        >
      </div>
    </div>
    <div :class="ROW">
      <CommonLabel :for="id('every')" class="sm:pt-2">{{
        t('deploy.server.heartbeats.field.every')
      }}</CommonLabel>
      <div class="grid gap-1">
        <CommonNativeSelect
          :id="id('every')"
          v-model="draft.every"
          size="form"
          class="w-full"
          :aria-invalid="problem('every') ? true : undefined"
          :aria-describedby="errorId('every') ?? 'deploy-heartbeat-every-hint'"
          data-testid="deploy.server.heartbeats.form.every"
        >
          <CommonNativeSelectOption value="">{{
            t('deploy.server.heartbeats.everyNone')
          }}</CommonNativeSelectOption>
          <CommonNativeSelectOption
            v-for="minutes in HEARTBEAT_EVERY_MINUTES"
            :key="minutes"
            :value="String(minutes)"
            >{{ t('deploy.server.heartbeats.minutes', { n: minutes }, minutes) }}</CommonNativeSelectOption
          >
        </CommonNativeSelect>
        <p
          v-if="problem('every')"
          :id="errorId('every')"
          class="text-danger text-xs"
          role="alert"
          data-testid="deploy.server.heartbeats.form.every.error"
        >
          {{ t('deploy.server.heartbeats.invalid.every') }}
        </p>
        <p v-else id="deploy-heartbeat-every-hint" class="text-text-3 text-xs">
          {{ t('deploy.server.heartbeats.hint.every') }}
        </p>
      </div>
    </div>
    <div :class="ROW">
      <CommonLabel for="deploy-heartbeat-after" class="sm:pt-2">{{
        t('deploy.server.heartbeats.field.after')
      }}</CommonLabel>
      <div class="grid gap-1">
        <CommonNativeSelect
          id="deploy-heartbeat-after"
          v-model="draft.after"
          size="form"
          class="w-full"
          aria-describedby="deploy-heartbeat-after-hint"
          data-testid="deploy.server.heartbeats.form.after"
        >
          <CommonNativeSelectOption value="">{{
            t('deploy.server.heartbeats.afterNone')
          }}</CommonNativeSelectOption>
          <CommonNativeSelectOption v-for="slug in afters" :key="slug" :value="slug">{{
            slug
          }}</CommonNativeSelectOption>
        </CommonNativeSelect>
        <p id="deploy-heartbeat-after-hint" class="text-text-3 text-xs">
          {{ t('deploy.server.heartbeats.hint.after') }}
        </p>
      </div>
    </div>
    <div class="flex flex-wrap justify-end gap-2">
      <CommonButton
        type="button"
        size="sm"
        variant="secondary"
        data-testid="deploy.server.heartbeats.form.cancel"
        @click="emit('close')"
        >{{ t('deploy.server.heartbeats.cancel') }}</CommonButton
      >
      <CommonButton
        type="submit"
        size="sm"
        :disabled-reason="changesOff"
        data-testid="deploy.server.heartbeats.form.review"
        >{{ t('deploy.server.review') }}</CommonButton
      >
    </div>
  </form>
</template>

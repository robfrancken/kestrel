<script setup lang="ts">
import { isUntrustedBranchRun, type BranchDatabaseMode } from '@suite/contracts';
import { Play } from '@lucide/vue';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonInput,
  CommonLabel,
  CommonMoreFold,
  CommonNotice,
  CommonRadioCardGroup,
  CommonSpinner,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useMenuDialogFocus } from '#app/shared/focus';

import { databaseCards, databaseModes, RUN_LOG, userWorktreeSite } from '../composables/branch';
import { linkedSite } from '../composables/view';
import { useBranchStore } from '../stores/branch';
import { useSitesStore } from '../stores/sites';
import { useManagerUiStore } from '../stores/ui';
import BranchDatabaseCard from './BranchDatabaseCard.vue';
import BranchPlanView from './BranchPlanView.vue';
import BranchProgress from './BranchProgress.vue';

// The Run branch dialog (local sites design §9, §11.1; WP 13.12a; UI-6 board "OutBranch", v2: grey section
// labels and the database cards; no icon tiles), also for a branch site's Reset database and Remove, and for an
// update when the branch runs already (it keeps its database, so there is no database choice): the ref field (a branch, origin/<branch> or a pull request, with the Project's branches
// suggested), the database as two cards with the rest under More, where it will open, the plan the core built, and
// Run, the one primary button, which applies that plan by its id. Opening it runs nothing. Once Run is pressed the
// dialog follows the run; closing it leaves the run going.
const { t, locale } = useI18n();
/** Opened from a menu (the site's ···), it returns focus to the menu's trigger (the keyboard hunt of 2026-11-18). */
const menuFocus = useMenuDialogFocus();
const branch = useBranchStore();
const sites = useSitesStore();
const ui = useManagerUiStore();

/** While a run shows, the kind it ran with: once a new branch site exists, the request turns to `update`. */
const kind = computed(
  () =>
    (branch.run !== null ? branch.ran?.kind : undefined) ??
    branch.request?.kind ??
    branch.subject?.kind ??
    'create',
);
const form = computed(() => (branch.subject?.kind === 'create' ? branch.subject.form : null));
const site = computed(() =>
  branch.subject && branch.subject.kind !== 'create' ? sites.byId(branch.subject.siteId) : null,
);
const name = computed(() => site.value?.name ?? branch.plan?.site.name ?? '');
/** The main site a new branch runs beside, named in the title ("Run a branch of shop"). */
const mainSite = computed(() =>
  form.value === null
    ? null
    : linkedSite(sites.sites, {
        projectId: form.value.projectId,
        environmentKey: form.value.environmentKey ?? undefined,
      }),
);
const title = computed(() =>
  kind.value === 'create' && mainSite.value !== null
    ? t('sites.branch.title.createOf', { name: mainSite.value.name })
    : t(`sites.branch.title.${kind.value}`, { name: name.value }),
);
const description = computed(() =>
  kind.value === 'create' && mainSite.value !== null
    ? t('sites.branch.description.createOf', { name: mainSite.value.name })
    : t(`sites.branch.description.${kind.value}`),
);
// #347 review: a branch that runs in the user's own worktree is never updated (its HEAD would be detached).
const ownWorktree = computed(() => form.value !== null && userWorktreeSite(form.value, sites.sites) !== null);
const invalid = computed(
  () => form.value !== null && form.value.text.trim() !== '' && branch.request === null && !ownWorktree.value,
);
// Why Run is off (UI clarity, pass 2), the first reason that holds: its tooltip says so.
const runWhy = computed(() => {
  if (branch.planning) return t('sites.branch.why.planning');
  if (branch.applying) return t('sites.why.busy');
  const plan = branch.plan;
  if (plan === null) return branch.problem || t('sites.branch.why.noPlan');
  const text = plan.approval.typedText;
  return text !== null && branch.typed !== text ? t('sites.branch.typed', { text }) : undefined;
});
// A run of someone else's code is never offered a copy of the main database (the core refuses it too).
const modes = computed(() =>
  databaseModes(
    branch.plan?.database?.engine ?? null,
    branch.request?.kind === 'create' && isUntrustedBranchRun(branch.request),
  ),
);
const pullRequest = computed(() => {
  const shown = form.value;
  return shown?.handed && shown.pullRequest && shown.text.trim() === shown.handed.branch
    ? shown.pullRequest
    : null;
});

const cards = computed(() => databaseCards(modes.value));
/** The hint's placeholders, passed in: written in the message, vue-i18n reads their angle brackets as HTML. */
const REF_PLACEHOLDERS = { branch: '<branch>', number: '<n>' };
// The other modes fold under More, open while one of them is picked. The fold names only what it holds ("More: empty"
// when no copy is offered and the fresh-from-migrations mode is a card).
const moreOpen = shallowRef(false);
const moreLabel = computed(() =>
  t('sites.branch.moreModes', {
    modes: new Intl.ListFormat(locale.value, { type: 'disjunction' }).format(
      cards.value.more.map((mode) => t(`sites.branch.moreMode.${mode}`)),
    ),
  }),
);
watch(
  () => form.value?.database,
  (mode) => {
    if (mode !== undefined && cards.value.more.includes(mode)) moreOpen.value = true;
  },
  { immediate: true },
);
const runLabel = computed(() => {
  const text = form.value?.text.trim() ?? '';
  return kind.value === 'create' && text !== '' && !invalid.value
    ? t('sites.branch.run.createNamed', { ref: text })
    : t(`sites.branch.run.${kind.value}`);
});

function onDatabase(mode: string): void {
  branch.edit({ database: mode as BranchDatabaseMode });
}

/** The branch site's run log, in its Logs tab. */
function showLog(): void {
  const run = branch.run;
  if (run === null) return;
  branch.close();
  ui.showLog(run.siteId, RUN_LOG);
}

function showSite(): void {
  const run = branch.run;
  if (run === null) return;
  branch.close();
  ui.select(run.siteId);
}
</script>

<template>
  <CommonDialog :open="branch.open" @update:open="(next: boolean) => !next && branch.close()">
    <!-- One column the dialog's width: a long branch name in Run's label truncates instead of widening it. -->
    <CommonDialogContent
      v-if="branch.open"
      class="grid-cols-1 sm:max-w-[540px] xl:max-w-[600px]"
      data-testid="sites.branch.dialog"
      @open-auto-focus="menuFocus.onOpen()"
      @close-auto-focus="menuFocus.onClose"
    >
      <CommonDialogHeader class="flex-row items-start gap-3 text-left">
        <div class="grid min-w-0 gap-1">
          <CommonDialogTitle>{{ title }}</CommonDialogTitle>
          <CommonDialogDescription>{{ description }}</CommonDialogDescription>
        </div>
      </CommonDialogHeader>
      <div class="-mx-1 grid max-h-[60vh] min-w-0 gap-5 overflow-auto px-1">
        <form v-if="form && branch.run === null" class="grid gap-5" @submit.prevent>
          <div class="grid gap-2">
            <CommonLabel
              for="sites-branch-branch"
              class="text-text-3 text-xs font-medium tracking-wide uppercase"
              >{{ t('sites.branch.branch') }}</CommonLabel
            >
            <CommonInput
              id="sites-branch-branch"
              :model-value="form.text"
              autocomplete="off"
              spellcheck="false"
              maxlength="256"
              class="font-mono"
              :placeholder="t('sites.branch.branchPlaceholder')"
              :aria-invalid="invalid || undefined"
              aria-describedby="sites-branch-branch-hint"
              list="sites-branch-suggestions"
              data-testid="sites.branch.branch"
              @update:model-value="(text: string | number) => branch.edit({ text: String(text) })"
            />
            <datalist id="sites-branch-suggestions" data-testid="sites.branch.suggestions">
              <option v-for="suggestion in branch.suggestions" :key="suggestion" :value="suggestion" />
            </datalist>
            <p
              v-if="pullRequest && !invalid"
              id="sites-branch-branch-hint"
              class="text-text-3 text-xs"
              data-testid="sites.branch.pullRequest"
            >
              {{ t('sites.branch.pullRequest', { number: pullRequest.number, author: pullRequest.author }) }}
            </p>
            <p
              v-else
              id="sites-branch-branch-hint"
              class="text-xs"
              :class="invalid ? 'text-danger' : 'text-text-3'"
              data-testid="sites.branch.hint"
            >
              {{
                t(
                  ownWorktree
                    ? 'sites.branch.userWorktree'
                    : invalid
                      ? 'sites.branch.invalid'
                      : 'sites.branch.hint',
                  REF_PLACEHOLDERS,
                )
              }}
            </p>
          </div>
          <div v-if="kind !== 'update'" class="grid gap-2">
            <p id="sites-branch-database" class="text-text-3 text-xs font-medium tracking-wide uppercase">
              {{ t('sites.branch.database') }}
            </p>
            <!-- Side by side where two fit, as board OutBranch draws them; the fold takes the whole row. -->
            <CommonRadioCardGroup
              :model-value="form.database"
              aria-labelledby="sites-branch-database"
              class="xl:grid-cols-2"
              data-testid="sites.branch.database"
              @update:model-value="(mode) => onDatabase(String(mode))"
            >
              <BranchDatabaseCard v-for="mode in cards.cards" :key="mode" :mode="mode" />
              <CommonMoreFold
                v-if="cards.more.length > 0"
                v-model:open="moreOpen"
                :label="moreLabel"
                class="xl:col-span-2"
                data-testid="sites.branch.database.more"
              >
                <div class="grid gap-2 xl:grid-cols-2">
                  <BranchDatabaseCard v-for="mode in cards.more" :key="mode" :mode="mode" />
                </div>
              </CommonMoreFold>
            </CommonRadioCardGroup>
          </div>
        </form>

        <p v-if="branch.planning" class="text-text-3 flex items-center gap-2 text-xs" role="status">
          <CommonSpinner class="size-3.5" aria-hidden="true" />
          {{ t('sites.branch.planning') }}
        </p>
        <CommonNotice v-if="branch.changed" tone="needsYou" data-testid="sites.branch.changed">
          {{ t('sites.branch.changed') }}
        </CommonNotice>
        <CommonNotice v-if="branch.problem" tone="failed" data-testid="sites.branch.problem">
          {{ branch.problem }}
        </CommonNotice>

        <BranchProgress
          v-if="branch.run && branch.ran"
          :plan="branch.ran"
          :run="branch.run"
          @show-log="showLog"
        />
        <BranchPlanView v-else-if="branch.plan" :plan="branch.plan" />
      </div>
      <CommonDialogFooter>
        <template v-if="branch.run === null">
          <CommonButton variant="secondary" data-testid="sites.branch.close" @click="branch.close()">{{
            t('sites.branch.dismiss')
          }}</CommonButton>
          <CommonButton
            :variant="kind === 'create' || kind === 'update' ? 'default' : 'destructive'"
            :disabled-reason="runWhy"
            class="min-w-0 shrink"
            :title="runWhy ? undefined : runLabel"
            data-testid="sites.branch.run"
            @click="branch.apply()"
          >
            <CommonSpinner v-if="branch.applying" class="size-3.5" aria-hidden="true" />
            <Play v-else-if="kind === 'create' || kind === 'update'" class="size-3.5" aria-hidden="true" />
            <span class="truncate">{{ runLabel }}</span>
          </CommonButton>
        </template>
        <template v-else>
          <CommonButton
            v-if="branch.running"
            variant="secondary"
            data-testid="sites.branch.cancel"
            @click="branch.cancel()"
            >{{ t('sites.branch.cancel') }}</CommonButton
          >
          <CommonButton
            :variant="branch.running || kind === 'remove' ? 'ghost' : 'outline'"
            data-testid="sites.branch.close"
            @click="branch.close()"
            >{{ t('sites.branch.close') }}</CommonButton
          >
          <CommonButton
            v-if="!branch.running && kind !== 'remove'"
            data-testid="sites.branch.showSite"
            @click="showSite"
            >{{ t('sites.branch.showSite') }}</CommonButton
          >
        </template>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>

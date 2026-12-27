<script setup lang="ts">
import {
  FINDING_DESCRIPTION_MAX,
  FINDING_TITLE_MAX,
  FindingTitleSchema,
  type ReviewSession,
} from '@suite/contracts';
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
  CommonTextarea,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { textWhy } from '../composables/why';
import { useEvidenceStore } from '../stores/evidence';
import { useFindingsStore } from '../stores/findings';
import { useReviewWindowStore } from '../stores/window';

// File a finding from a step (capture and snapshot design §8.3; WP 14.14b): its title and what happened, and what it
// bundles: the step's newest screenshot and capture, the site's records of the capture's requests, and the step's
// database diff while the session tracks database changes. Nothing is posted here. Hunt 6: the title starts as the
// first line of the step's note (design call 11), and the list names only what this target can keep (design call 22):
// site records only for a branch site, and no database line at a URL, where there is never a diff.
const props = defineProps<{ session: ReviewSession }>();
const { t } = useI18n();
const findings = useFindingsStore();
const evidence = useEvidenceStore();
const windows = useReviewWindowStore();

const title = shallowRef('');
const description = shallowRef('');
/** The first line of the step's note with words on it, cut to fit a title. */
const noteTitle = (stepId: string | undefined): string =>
  (props.session.steps.find((each) => each.id === stepId)?.note ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== '')
    ?.slice(0, FINDING_TITLE_MAX) ?? '';
watch(
  () => findings.filing,
  (filing) => {
    title.value = noteTitle(filing?.stepId);
    description.value = '';
  },
);
const open = computed({
  get: () => findings.filing !== null,
  set: (value: boolean) => {
    if (!value) findings.filing = null;
  },
});
const stepId = computed(() => findings.filing?.stepId ?? '');
const stepTitle = computed(
  () => props.session.steps.find((each) => each.id === stepId.value)?.title ?? stepId.value,
);
const valid = computed(() => FindingTitleSchema.safeParse(title.value).success);
// Why File is off (UI clarity, pass 2), the first reason that holds: its tooltip says so.
const submitWhy = computed(() =>
  valid.value
    ? findings.busy
      ? t('review.why.busy')
      : undefined
    : textWhy(t, title.value, FINDING_TITLE_MAX),
);

/** What the database part of it will be: the step's diff once its snapshot is ready, else why there is none. */
const database = computed(() => {
  const tracking = findings.tracking;
  if (!tracking?.available) return 'noDatabase';
  if (!tracking.on) return 'notTracked';
  const step = tracking.step?.stepId === stepId.value ? tracking.step : null;
  return step === null ? 'notStarted' : step.state;
});
const target = computed(() => props.session.target);
/** The site's records of the capture's requests: only a branch site keeps them (the core's findings service). */
const siteRecords = computed(() => target.value.kind === 'site' && target.value.siteId !== null);
const bundles = computed(() => [
  {
    key: 'screenshot',
    text: t(
      evidence.forStep(stepId.value).length > 0
        ? 'review.finding.file.screenshot'
        : 'review.finding.file.noScreenshot',
    ),
  },
  {
    key: 'capture',
    text: t(
      windows.forStep(stepId.value).length === 0
        ? 'review.finding.file.noCapture'
        : siteRecords.value
          ? 'review.finding.file.capture'
          : 'review.finding.file.captureOnly',
    ),
  },
  ...(target.value.kind === 'url'
    ? []
    : [{ key: 'database', text: t(`review.finding.file.database.${database.value}`) }]),
]);

async function file(): Promise<void> {
  if (valid.value) await findings.create(title.value, description.value);
}
</script>

<template>
  <CommonDialog v-model:open="open">
    <CommonDialogContent class="sm:max-w-lg" data-testid="review.finding.file">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('review.finding.file.title') }}</CommonDialogTitle>
        <CommonDialogDescription>{{ stepTitle }}</CommonDialogDescription>
      </CommonDialogHeader>
      <form class="grid gap-3" @submit.prevent="file">
        <div class="grid gap-1.5">
          <CommonLabel for="review-finding-title">{{ t('review.finding.file.titleLabel') }}</CommonLabel>
          <CommonInput
            id="review-finding-title"
            v-model="title"
            size="form"
            autocomplete="off"
            :maxlength="FINDING_TITLE_MAX"
            data-testid="review.finding.file.titleInput"
          />
        </div>
        <div class="grid gap-1.5">
          <CommonLabel for="review-finding-description">{{
            t('review.finding.file.descriptionLabel')
          }}</CommonLabel>
          <CommonTextarea
            id="review-finding-description"
            v-model="description"
            size="form"
            rows="4"
            :maxlength="FINDING_DESCRIPTION_MAX"
            data-testid="review.finding.file.description"
          />
        </div>
        <div class="grid gap-1">
          <p class="text-text-2 text-xs font-medium">{{ t('review.finding.file.bundles') }}</p>
          <ul
            class="text-text-3 grid list-disc gap-0.5 pl-5 text-xs"
            data-testid="review.finding.file.bundled"
          >
            <li
              v-for="part in bundles"
              :key="part.key"
              :data-testid="`review.finding.file.bundled.${part.key}`"
            >
              {{ part.text }}
            </li>
          </ul>
        </div>
        <CommonDialogFooter>
          <CommonButton
            type="button"
            variant="secondary"
            data-testid="review.finding.file.cancel"
            @click="open = false"
            >{{ t('review.finding.file.cancel') }}</CommonButton
          >
          <CommonButton
            type="submit"
            :disabled="!valid"
            :disabled-reason="submitWhy"
            data-testid="review.finding.file.submit"
            >{{ t('review.finding.file.submit') }}</CommonButton
          >
        </CommonDialogFooter>
      </form>
    </CommonDialogContent>
  </CommonDialog>
</template>

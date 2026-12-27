<script setup lang="ts">
import {
  BUILT_IN_CHECKLIST,
  CHARTER_MAX,
  CharterSchema,
  EXPLORE_MINUTES,
  REVIEW_LIMITS,
  StepTitleSchema,
  type ChecklistChoice,
  type ExploreMinutes,
} from '@suite/contracts';
import { ChevronDown } from '@lucide/vue';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuSeparator,
  CommonDropdownMenuTrigger,
  CommonInput,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonTextarea,
} from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { textWhy } from '../composables/why';
import { useSessionStore } from '../stores/session';

// The checklist picker (review design §4.1): the base branch's checklists, the built-in smoke test, and Custom…, a
// checklist typed in for this session (its steps are labelled Added by the tester in everything posted). Phase 3 plan
// §3.2.1 (PR 11): Exploratory session…, a charter and a time box in place of steps.
// UI design pass (board AirSession): `quiet` makes it the footer line's link, "Change the checklist".
const props = defineProps<{ label: string; disabled?: boolean; quiet?: boolean }>();
const emit = defineEmits<{ choose: [choice: ChecklistChoice] }>();
const { t } = useI18n();
const sessions = useSessionStore();

const files = computed(() => (sessions.checklists?.problem === null ? sessions.checklists.checklists : []));

const customOpen = shallowRef(false);
const name = shallowRef('');
const stepsText = shallowRef('');
const titles = computed(() =>
  stepsText.value
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== ''),
);
const valid = computed(
  () =>
    name.value.trim() !== '' &&
    name.value.trim().length <= REVIEW_LIMITS.checklistName &&
    titles.value.length > 0 &&
    titles.value.length <= REVIEW_LIMITS.steps &&
    titles.value.every((title) => StepTitleSchema.safeParse(title).success),
);

function openCustom(): void {
  name.value = t('review.checklist.customName');
  stepsText.value = '';
  customOpen.value = true;
}

const exploreOpen = shallowRef(false);
const charter = shallowRef('');
const minutes = shallowRef<ExploreMinutes>(60);
const charterValid = computed(() => CharterSchema.safeParse(charter.value).success);
// Why Use is off in each dialog (UI clarity, pass 2): its tooltip says so.
const exploreWhy = computed(() => (charterValid.value ? undefined : textWhy(t, charter.value, CHARTER_MAX)));
const customWhy = computed(() =>
  valid.value
    ? undefined
    : t('review.why.custom', { steps: REVIEW_LIMITS.steps, max: REVIEW_LIMITS.stepTitle }),
);

function openExplore(): void {
  charter.value = '';
  minutes.value = 60;
  exploreOpen.value = true;
}

function useExplore(): void {
  if (!charterValid.value) return;
  exploreOpen.value = false;
  emit('choose', { kind: 'explore', charter: charter.value.trim(), minutes: minutes.value });
}

function onMinutes(event: Event): void {
  const chosen = Number((event.target as HTMLSelectElement).value);
  const found = EXPLORE_MINUTES.find((each) => each === chosen);
  if (found !== undefined) minutes.value = found;
}

function useCustom(): void {
  if (!valid.value) return;
  customOpen.value = false;
  emit('choose', { kind: 'adhoc', name: name.value.trim(), steps: titles.value });
}
</script>

<template>
  <CommonDropdownMenu>
    <CommonDropdownMenuTrigger as-child :disabled="props.disabled">
      <CommonButton
        :variant="quiet ? 'link' : 'outline'"
        size="xs"
        class="max-w-64 min-w-0"
        :class="quiet ? 'text-text-2 h-auto p-0 text-xs underline' : ''"
        :aria-label="quiet ? undefined : t('review.checklist.pickerLabel', { name: label })"
        :disabled-reason="props.disabled ? t('review.why.superseded') : undefined"
        data-testid="review.checklist.picker"
      >
        <span class="truncate">{{ label }}</span>
        <ChevronDown v-if="!quiet" class="text-text-3 size-3.5 shrink-0" aria-hidden="true" />
      </CommonButton>
    </CommonDropdownMenuTrigger>
    <CommonDropdownMenuContent align="start" class="w-64" data-testid="review.checklist.menu">
      <CommonDropdownMenuItem
        v-for="list in files"
        :key="list.id"
        :data-testid="`review.checklist.option.${list.id}`"
        @select="emit('choose', { kind: 'file', id: list.id })"
        >{{ list.name }}</CommonDropdownMenuItem
      >
      <CommonDropdownMenuItem
        data-testid="review.checklist.option.builtIn"
        @select="emit('choose', { kind: 'builtIn' })"
        >{{ t('review.checklist.builtIn', { name: BUILT_IN_CHECKLIST.name }) }}</CommonDropdownMenuItem
      >
      <CommonDropdownMenuSeparator />
      <CommonDropdownMenuItem data-testid="review.checklist.option.custom" @select="openCustom">{{
        t('review.checklist.custom')
      }}</CommonDropdownMenuItem>
      <CommonDropdownMenuItem data-testid="review.checklist.explore" @select="openExplore">{{
        t('review.checklist.explore')
      }}</CommonDropdownMenuItem>
    </CommonDropdownMenuContent>
  </CommonDropdownMenu>
  <CommonDialog v-model:open="exploreOpen">
    <CommonDialogContent class="sm:max-w-md" data-testid="review.explore.startDialog">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('review.explore.startTitle') }}</CommonDialogTitle>
        <CommonDialogDescription>{{ t('review.explore.startDescription') }}</CommonDialogDescription>
      </CommonDialogHeader>
      <div class="grid gap-3">
        <div class="grid gap-1.5">
          <CommonLabel for="review-explore-charter">{{ t('review.explore.charterLabel') }}</CommonLabel>
          <CommonTextarea
            id="review-explore-charter"
            v-model="charter"
            size="form"
            rows="3"
            :maxlength="CHARTER_MAX"
            class="text-sm"
            :placeholder="t('review.explore.charterPlaceholder')"
            data-testid="review.explore.charter"
          />
        </div>
        <div class="grid gap-1.5">
          <CommonLabel for="review-explore-minutes">{{ t('review.explore.minutesLabel') }}</CommonLabel>
          <CommonNativeSelect
            id="review-explore-minutes"
            size="form"
            class="w-full"
            :model-value="String(minutes)"
            data-testid="review.explore.minutes"
            @change="onMinutes"
          >
            <CommonNativeSelectOption v-for="each in EXPLORE_MINUTES" :key="each" :value="String(each)">{{
              t('review.explore.minutes', { n: each })
            }}</CommonNativeSelectOption>
          </CommonNativeSelect>
        </div>
      </div>
      <CommonDialogFooter>
        <CommonButton variant="secondary" data-testid="review.explore.cancel" @click="exploreOpen = false">{{
          t('review.explore.cancel')
        }}</CommonButton>
        <CommonButton :disabled-reason="exploreWhy" data-testid="review.explore.use" @click="useExplore">{{
          t('review.explore.use')
        }}</CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
  <CommonDialog v-model:open="customOpen">
    <CommonDialogContent class="sm:max-w-md" data-testid="review.checklist.customDialog">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('review.checklist.customTitle') }}</CommonDialogTitle>
        <CommonDialogDescription>{{ t('review.checklist.customDescription') }}</CommonDialogDescription>
      </CommonDialogHeader>
      <div class="grid gap-3">
        <div class="grid gap-1.5">
          <CommonLabel for="review-custom-name">{{ t('review.checklist.customNameLabel') }}</CommonLabel>
          <CommonInput
            id="review-custom-name"
            v-model="name"
            size="form"
            :maxlength="REVIEW_LIMITS.checklistName"
            data-testid="review.checklist.customName"
          />
        </div>
        <div class="grid gap-1.5">
          <CommonLabel for="review-custom-steps">{{ t('review.checklist.customStepsLabel') }}</CommonLabel>
          <CommonTextarea
            id="review-custom-steps"
            v-model="stepsText"
            size="form"
            rows="6"
            class="text-sm"
            data-testid="review.checklist.customSteps"
          />
        </div>
      </div>
      <CommonDialogFooter>
        <CommonButton
          variant="secondary"
          data-testid="review.checklist.customCancel"
          @click="customOpen = false"
          >{{ t('review.checklist.customCancel') }}</CommonButton
        >
        <CommonButton
          :disabled-reason="customWhy"
          data-testid="review.checklist.customUse"
          @click="useCustom"
          >{{ t('review.checklist.customUse') }}</CommonButton
        >
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>

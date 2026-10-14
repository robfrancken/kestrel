<script setup lang="ts">
import {
  CommonQuestionnaire,
  CommonQuestionnaireActions,
  CommonQuestionnaireChoice,
  CommonQuestionnaireChoiceDescription,
  CommonQuestionnaireChoices,
  CommonQuestionnaireDescription,
  CommonQuestionnaireError,
  CommonQuestionnaireInput,
  CommonQuestionnaireItem,
  CommonQuestionnaireNext,
  CommonQuestionnairePrevious,
  CommonQuestionnaireProgress,
  CommonQuestionnaireSkip,
  CommonQuestionnaireSubmit,
  CommonQuestionnaireTitle,
} from '#ui-kit/common';
</script>

<template>
  <CommonQuestionnaire class="w-96">
    <CommonQuestionnaireProgress />
    <CommonQuestionnaireItem name="engine" required>
      <CommonQuestionnaireTitle>Which engine do you use most?</CommonQuestionnaireTitle>
      <CommonQuestionnaireDescription>Pick one.</CommonQuestionnaireDescription>
      <CommonQuestionnaireChoices>
        <CommonQuestionnaireChoice value="postgres">
          PostgreSQL
          <CommonQuestionnaireChoiceDescription
            >Including Postgres-compatible servers.</CommonQuestionnaireChoiceDescription
          >
        </CommonQuestionnaireChoice>
        <CommonQuestionnaireChoice value="mysql">MySQL</CommonQuestionnaireChoice>
      </CommonQuestionnaireChoices>
      <CommonQuestionnaireError />
    </CommonQuestionnaireItem>
    <CommonQuestionnaireItem name="other">
      <CommonQuestionnaireTitle>Anything else?</CommonQuestionnaireTitle>
      <CommonQuestionnaireInput />
    </CommonQuestionnaireItem>
    <CommonQuestionnaireActions>
      <CommonQuestionnairePrevious />
      <CommonQuestionnaireSkip />
      <CommonQuestionnaireNext />
      <CommonQuestionnaireSubmit />
    </CommonQuestionnaireActions>
  </CommonQuestionnaire>
</template>

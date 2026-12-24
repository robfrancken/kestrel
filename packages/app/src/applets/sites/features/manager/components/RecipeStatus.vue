<script setup lang="ts">
import type { RecipeSource, SitesRecipeState, SitesRecipeSuggestion } from '@suite/contracts';
import { CommonAlert, CommonAlertDescription, CommonAlertTitle } from '@suite/ui-kit';
import { ShieldAlert } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { PROJECT_FILE } from '../stores/recipe';

// The top of the Recipe tab (local sites design §4.3, §10.1, §10.2): where the recipe comes from (the file, a
// suggestion, an invalid section, or no Project), the command lines main's box will ask about before the next start,
// and, for a suggestion, the files it was read from with what each filled and what it skipped. All of it is text. A
// recipe read from the file says nothing here: the tab's blue strip already says it's saved in the project file.
const props = defineProps<{ state: SitesRecipeState | null; suggestion: SitesRecipeSuggestion | null }>();
const i18n = useI18n();
const { t } = i18n;

const stateText = computed(() => {
  const read = props.state;
  if (read === null || read.state === 'ok') return '';
  if (read.state === 'invalid')
    return t('sites.recipe.state.invalid', {
      file: PROJECT_FILE,
      path: read.error?.path ?? 'sites',
      message: read.error?.message ?? '',
    });
  return t(`sites.recipe.state.${read.state}`, { file: PROJECT_FILE });
});

/** A skipped entry (`<what>: <reason code>`) in words, the reason from the locale when it knows the code. */
function skippedText(entry: string): string {
  const at = entry.lastIndexOf(': ');
  if (at === -1) return entry;
  const code = entry.slice(at + 2);
  const reason = i18n.te(`sites.recipe.skipReason.${code}`) ? t(`sites.recipe.skipReason.${code}`) : code;
  return t('sites.recipe.skippedEntry', { what: entry.slice(0, at), reason });
}

const sourceLabel = (source: RecipeSource): string =>
  source.file === null
    ? t(`sites.recipe.sourceKind.${source.kind}`)
    : t('sites.recipe.sourceFile', { kind: t(`sites.recipe.sourceKind.${source.kind}`), file: source.file });
</script>

<template>
  <p v-if="stateText" class="text-text-2 text-sm" aria-live="polite" data-testid="sites.recipe.state">
    {{ stateText }}
  </p>

  <CommonAlert v-if="state?.approval === 'needed'" data-testid="sites.recipe.approval">
    <ShieldAlert aria-hidden="true" />
    <CommonAlertTitle>{{ t('sites.recipe.approval.title') }}</CommonAlertTitle>
    <CommonAlertDescription class="grid gap-1.5">
      <p>{{ t('sites.recipe.approval.needed') }}</p>
      <ul class="grid gap-0.5 font-mono text-xs">
        <li v-for="line in state.commands" :key="line" class="break-all">{{ line }}</li>
      </ul>
    </CommonAlertDescription>
  </CommonAlert>
  <p
    v-else-if="state?.approval === 'approved'"
    class="text-text-3 text-xs"
    data-testid="sites.recipe.approval"
  >
    {{ t('sites.recipe.approval.approved') }}
  </p>

  <section
    v-if="suggestion && suggestion.sources.length > 0"
    class="grid gap-1"
    data-testid="sites.recipe.suggestion"
  >
    <h3 class="text-text-3 text-caption font-medium tracking-wide uppercase">
      {{ t('sites.recipe.suggestionTitle') }}
    </h3>
    <ul class="grid gap-1 text-xs">
      <li
        v-for="(source, index) in suggestion.sources"
        :key="index"
        class="text-text-2 grid gap-0.5"
        :data-testid="`sites.recipe.suggestion.source.${source.kind}`"
      >
        <span class="text-text font-medium">{{ sourceLabel(source) }}</span>
        <span v-if="source.used.length > 0">{{
          t('sites.recipe.used', { keys: source.used.join(', ') })
        }}</span>
        <span v-if="source.skipped.length > 0" class="text-text-3">{{
          t('sites.recipe.skipped', { entries: source.skipped.map(skippedText).join('; ') })
        }}</span>
      </li>
    </ul>
  </section>
</template>

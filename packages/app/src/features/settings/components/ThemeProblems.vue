<script setup lang="ts">
import { THEME_GROUPS, type ThemeGroup, type ThemeProblem } from '@suite/contracts';
import { useI18n } from 'vue-i18n';

// A theme's problems (theming design §4), one line each, saying when a colour was replaced by the base theme's. A line
// leads with plain words ("Secondary text on soft surfaces …"), with the theme file's keys after it in small type; a
// key with no plain name (one the file made up) is said as itself (the hunt of 2026-11-17).
withDefaults(defineProps<{ problems: ThemeProblem[]; testid?: string }>(), {
  testid: 'settings.themes.problems',
});
const i18n = useI18n();
const { t, locale } = i18n;

/** An environment's keys: its colour, the text on it, its wash, its pill's text and its border. */
const ENV_KEY = /^env\.([a-z]+?)(?:-(foreground|soft|text|border))?$/;

/** A theme setting's key ('tokens.muted-foreground'): only these are looked up, as the file's keys are its own text. */
const isThemeKey = (key: string): boolean => {
  const [group = '', token = ''] = key.split('.');
  return Object.hasOwn(THEME_GROUPS, group) && THEME_GROUPS[group as ThemeGroup].keys.includes(token);
};

/** A key's plain name ("secondary text"), or null when it has none. */
function plain(key: string | null): string | null {
  if (key === null || !isThemeKey(key)) return null;
  const env = ENV_KEY.exec(key);
  if (env && i18n.te(`settings.field.${env[1]}`))
    return t(`settings.themes.part.env.${env[2] ?? 'colour'}`, {
      environment: t(`settings.field.${env[1]}`),
    });
  const path = `settings.themes.part.${key}`;
  return i18n.te(path) ? t(path) : null;
}

const line = (problem: ThemeProblem): string => {
  const key = plain(problem.key);
  const text = t(`settings.themes.problem.${problem.code}`, {
    key: key ?? problem.key,
    against: plain(problem.against) ?? problem.against ?? '',
    ratio: problem.ratio ?? '',
    required: problem.required ?? '',
    line: problem.line ?? '?',
  });
  const whole = problem.replaced ? `${text} ${t('settings.themes.problem.replaced')}` : text;
  // A plain name starts the sentence; a key said as itself keeps its own case.
  return key === null ? whole : whole.charAt(0).toLocaleUpperCase(locale.value) + whole.slice(1);
};

/** The file's keys the plain words stand for; null when the line already says them. */
const keys = (problem: ThemeProblem): string | null => {
  if (plain(problem.key) === null && plain(problem.against) === null) return null;
  return problem.against === null
    ? problem.key
    : t('settings.themes.problem.pair', { key: problem.key, against: problem.against });
};
</script>

<template>
  <ul class="flex flex-col gap-1.5 text-xs" :data-testid="testid">
    <li v-for="(problem, index) in problems" :key="index" class="text-text-2">
      {{ line(problem) }}
      <span
        v-if="keys(problem)"
        class="text-text-3 block font-mono text-[11px]"
        translate="no"
        :data-testid="`${testid}.keys`"
        >{{ keys(problem) }}</span
      >
    </li>
  </ul>
</template>

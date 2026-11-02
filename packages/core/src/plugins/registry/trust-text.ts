import type { EXTERNAL_DRIVER_FEATURES } from '@suite/driver-api/protocol';

import type { RegistryPlugin, RegistryVersion } from './schema';

// What main's trust prompt shows about a listed driver (WP 5.2 §3.6): the lines that come from the list, one per line,
// as `askOnce`'s `shown` counts them. Main's own sentences (what trusting a driver means) and its escaping of each value
// wrap these. `pnpm plugins:registry check` runs the same function over every listed version, so no listing can reach
// the user as `tooLongToConfirm`.

/** `askOnce`'s limits on what a dialog shows (programs/ask-once.ts): lines, and characters summed over them. */
export const TRUST_PROMPT_LIMITS = { lines: 40, chars: 2048 } as const;

/** Each server read a driver can claim, in the user's words. */
const FEATURE_WORDS: Record<(typeof EXTERNAL_DRIVER_FEATURES)[number], string> = {
  processList: 'server activity',
  locks: 'locks',
  serverStatus: 'server status',
  serverVariables: 'server settings',
  principals: 'users and roles',
  privileges: 'privileges',
  explainPlan: 'query plans',
  explainAnalyze: 'query plans with timing, which run the query',
};

/** A claimed feature in words; parseIndex admits only external drivers' features, so the id is only a fallback. */
const featureWords = (feature: string): string =>
  Object.hasOwn(FEATURE_WORDS, feature) ? FEATURE_WORDS[feature as keyof typeof FEATURE_WORDS] : feature;

/** The conformance summary in one line: what passed and was skipped, or which groups failed. */
function conformanceLine(conformance: RegistryVersion['conformance']): string {
  if (conformance === null) return 'Conformance: no results recorded.';
  const engines = Object.values(conformance.engines);
  const failed = engines.flatMap((engine) => engine.failed);
  if (failed.length > 0) {
    const groups = [...new Set(failed.map((failure) => failure.group))];
    return `Conformance: failed ${failed.length} checks: ${groups.join(', ')}.`;
  }
  const passed = engines.reduce((sum, engine) => sum + engine.passed.length, 0);
  const skipped = engines.reduce((sum, engine) => sum + engine.skipped.length, 0);
  return `Conformance: passed ${passed} checks, skipped ${skipped}.`;
}

/** The trust prompt's lines for one listed version, joined with `\n`. */
export function trustPromptText(plugin: RegistryPlugin, version: RegistryVersion): string {
  const { claims } = version;
  const opens = [
    ...claims.urlSchemes.map((scheme) => `${scheme}:// links`),
    ...claims.fileExtensions.map((extension) => `.${extension} files`),
  ];
  const lines = [
    `${plugin.name} ${version.version}`,
    `Publisher: ${plugin.publisher.name} (github.com/${plugin.publisher.github})`,
    `Repository: ${plugin.repository}`,
    `Licence: ${plugin.license}`,
    `Engines: ${claims.engines.map((engine) => `${engine.displayName} (${engine.engine})`).join(', ')}`,
    ...(opens.length > 0 ? [`Opens: ${opens.join(', ')}`] : []),
    ...(claims.features.length > 0
      ? [`Reads from the server: ${claims.features.map(featureWords).join(', ')}`]
      : []),
    conformanceLine(version.conformance),
  ];
  return lines.join('\n');
}

/** Why `text` is too long for the trust prompt (more than 40 lines or 2,048 characters), or null. */
export function trustPromptProblem(text: string): string | null {
  const lines = text.split('\n');
  const chars = lines.reduce((sum, line) => sum + line.length, 0);
  if (lines.length > TRUST_PROMPT_LIMITS.lines)
    return `the trust prompt is ${lines.length} lines, over ${TRUST_PROMPT_LIMITS.lines}`;
  if (chars > TRUST_PROMPT_LIMITS.chars)
    return `the trust prompt is ${chars.toLocaleString('en')} characters, over ${TRUST_PROMPT_LIMITS.chars.toLocaleString('en')}`;
  return null;
}

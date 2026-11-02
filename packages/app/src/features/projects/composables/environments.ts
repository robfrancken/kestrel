import {
  ENVIRONMENT_KEY_PATTERN,
  RISK_CLASSES,
  rungRank,
  type EnvironmentTag,
  type ProjectEnvironment,
  type SafetyLadder,
} from '@suite/contracts';

// Editing a Project's environments (suite integration §3.3): keys are derived from names and never change once
// saved, so links keep pointing at them.

/** A key for a new environment named `name`, unique among `taken`. */
export function environmentKey(name: string, taken: readonly string[]): string {
  const base =
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^[^a-z]+|-+$/g, '') || 'env';
  let key = base;
  for (let n = 2; taken.includes(key); n++) key = `${base}-${n}`;
  return ENVIRONMENT_KEY_PATTERN.test(key) ? key : `env-${key}`;
}

/** Whether every environment has a name, and there is at least one. */
export function environmentsValid(environments: readonly ProjectEnvironment[]): boolean {
  return environments.length > 0 && environments.every((e) => e.name.trim() !== '');
}

/**
 * Whether re-tagging from `from` to `to` makes the user's safety ladder less careful: a lower rung for any risk class,
 * or code runs no longer starting read-only. A renderer warning only; the core applies the ladder either way.
 */
export function tagLooser(ladder: SafetyLadder, from: EnvironmentTag, to: EnvironmentTag): boolean {
  const before = ladder[from];
  const after = ladder[to];
  return (
    (before.readOnlyByDefault && !after.readOnlyByDefault) ||
    RISK_CLASSES.some((riskClass) => rungRank(after[riskClass]) < rungRank(before[riskClass]))
  );
}

/** The saved environments that `next` re-tags to a looser level (tagLooser). */
export function looserEnvironments(
  ladder: SafetyLadder,
  saved: readonly ProjectEnvironment[],
  next: readonly ProjectEnvironment[],
): ProjectEnvironment[] {
  return next.filter((environment) => {
    const before = saved.find((e) => e.key === environment.key);
    return before !== undefined && tagLooser(ladder, before.tag, environment.tag);
  });
}

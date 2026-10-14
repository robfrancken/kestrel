import { ENVIRONMENT_KEY_PATTERN, type ProjectEnvironment } from '@suite/contracts';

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

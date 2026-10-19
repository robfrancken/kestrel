// SUITE_CHECK_JOBS caps how many workers each check runs at once: Vitest workers (`pnpm test`,
// `pnpm test:integration`), packages type-checked together (`pnpm typecheck`), the app's browser
// tests (`pnpm test:web`) and Electron apps (`pnpm test:e2e`). Unset, every tool keeps its own
// default. Low-memory machines set it to trade speed for memory (CONTRIBUTING.md, "Low-memory
// machines").

/**
 * The SUITE_CHECK_JOBS value, or undefined when it's unset or empty. Throws on anything but a whole number of 1 or
 * more, so a typo fails the check instead of quietly running it at full parallelism.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {number | undefined}
 */
export function checkJobs(env = process.env) {
  const value = env['SUITE_CHECK_JOBS'];
  if (value === undefined || value === '') return undefined;
  if (!/^[1-9]\d*$/.test(value)) {
    throw new Error(
      `SUITE_CHECK_JOBS must be a whole number of 1 or more, such as 2 (got ${JSON.stringify(value)}).`,
    );
  }
  return Number(value);
}

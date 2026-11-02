import { parseIndex } from '../../packages/core/src/plugins/registry/schema';
import { RegistryError } from '../../packages/core/src/plugins/registry/signature';
import {
  listingPrompt,
  trustPromptPieces,
  trustPromptProblem,
  worstUpdatePrompt,
} from '../../packages/core/src/plugins/registry/trust-text';

// What `pnpm plugins:registry check` refuses in a list (WP 5.2 §3.2): any rule of the core's parseIndex, and any listed
// version whose trust prompt (§3.6) would pass askOnce's limits, so no listing reaches a user as `tooLongToConfirm`.

/** The list's own `generatedAt`, so a list made earlier still checks; now when there is none to read. */
function madeAt(indexText: string): Date {
  try {
    const value: unknown = JSON.parse(indexText);
    const generatedAt = (value as { generatedAt?: unknown } | null)?.generatedAt;
    if (typeof generatedAt === 'string' && !Number.isNaN(Date.parse(generatedAt)))
      return new Date(generatedAt);
  } catch {
    // parseIndex names the broken JSON.
  }
  return new Date();
}

/** Every reason the list can't be signed, each naming the rule, or the driver and version: empty when it can. */
export function indexProblems(indexText: string): string[] {
  let index;
  try {
    index = parseIndex(indexText, { now: madeAt(indexText) });
  } catch (error) {
    if (error instanceof RegistryError) return [error.message];
    throw error;
  }
  return index.plugins.flatMap((plugin) =>
    plugin.versions.flatMap((version) => {
      // The longest boxes, with the passwords line Windows and Linux show: a first install, and an update whose every
      // "What changed" line shows (review of #525, L3).
      const problem =
        trustPromptProblem(trustPromptPieces(listingPrompt(plugin, version), 'linux')) ??
        trustPromptProblem(trustPromptPieces(worstUpdatePrompt(plugin, version), 'linux'));
      return problem === null ? [] : [`${plugin.id} ${version.version}: ${problem}.`];
    }),
  );
}

import type { SitesProjectSection } from '@suite/contracts';

import {
  ensureProgramApproved,
  programHash,
  type ProgramContext,
  type ProgramDeps,
} from '#core/programs/approve';
import type { AppStore } from '#core/store/types';
import { commandLine } from '../branches/recipe';
import type { LayeredTemplate } from './layers';

// Local sites design §10.1 and D8 (WP 13.8): commands from the project file's recipe and the user's own settings run
// only after main's "Run a program?" box approved that exact list, stored as a hash, so any change asks again. The
// list is the main site's: a branch site shares its main site's name and folder in the key, since its recipe is the
// main checkout's file. The box says where the lines run (2.37.0): the main site's own folder (`siteRecipe`), or its
// branch checkouts (`siteCommand`); each is approved apart. Detected commands, built by {brand}, never ask.

/** Whose list it is: the main site's name and folder; `branch` when its lines run in a branch checkout of it. */
export interface RecipeKey {
  name: string;
  program: string;
  branch: boolean;
}

const line = (key: string, argv: readonly string[]): string => `${key}: ${commandLine(argv)}`;

/**
 * Review Phase 3 plan §3.6: the personas' login command, `personas: <command line>`, as `{persona}` stands in it. It is
 * one of the recipe's lines, so the approval that lets the site start lets its personas sign in, and a change asks again.
 */
export const recipePersonaLines = (section: SitesProjectSection | null): string[] =>
  section?.personas ? [line('personas', section.personas.login)] : [];

/** The box's lines: every process from the recipe or the user, by key, `<key>: <command line>`; then the login's. */
export function recipeLines(
  templates: readonly LayeredTemplate[],
  section: SitesProjectSection | null,
): string[] {
  return [
    ...templates
      .filter((template) => template.origin !== 'detected')
      .sort((a, b) => a.key.localeCompare(b.key))
      .map((template) => line(template.key, template.argv)),
    ...recipePersonaLines(section),
  ];
}

/**
 * The lines of a section's processes alone, and its personas' login: what a branch site, which has no processes of the
 * user's, runs.
 */
export function recipeProcessLines(section: SitesProjectSection | null): string[] {
  return [
    ...Object.entries(section?.processes ?? {})
      .filter((entry): entry is [string, NonNullable<(typeof entry)[1]>] => entry[1] !== null)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => line(key, entry.run)),
    ...recipePersonaLines(section),
  ];
}

const recipeUse = (lines: readonly string[], key: RecipeKey) => ({
  use: key.branch ? ('siteCommand' as const) : ('siteRecipe' as const),
  name: key.name.slice(0, 100),
  program: key.program,
  args: lines,
});

/** The hash main's box stores when it approves `lines` for `key`. */
export const recipeHash = (lines: readonly string[], key: RecipeKey): string =>
  programHash(recipeUse(lines, key));

export function recipeApproval(
  lines: readonly string[],
  key: RecipeKey,
  store: Pick<AppStore, 'programApprovals'>,
): 'notNeeded' | 'needed' | 'approved' {
  if (lines.length === 0) return 'notNeeded';
  return store.programApprovals.has(recipeHash(lines, key)) ? 'approved' : 'needed';
}

/** Resolves once `lines` are approved for `key` (at once when they were, or there are none); PROMPT_CANCELLED else. */
export async function ensureRecipeApproved(
  lines: readonly string[],
  key: RecipeKey,
  context: ProgramContext,
  deps: ProgramDeps,
): Promise<void> {
  if (lines.length > 0) await ensureProgramApproved(recipeUse(lines, key), context, deps);
}
